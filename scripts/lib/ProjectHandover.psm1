#Requires -Version 7.6
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

Import-Module (Join-Path $PSScriptRoot 'KbIndex.psm1') -Force
Import-Module (Join-Path $PSScriptRoot 'DepsAudit.psm1') -Force
Import-Module (Join-Path $PSScriptRoot 'StudioSigning.psm1') -Global
Import-Module (Join-Path $PSScriptRoot 'TempGuard.psm1') -ErrorAction Stop

$script:HandoverUtf8 = [Text.UTF8Encoding]::new($false, $true)
$script:HandoverUtf8Lossy = [Text.UTF8Encoding]::new($false, $false)
$script:HandoverZipUtf8 = [Text.UTF8Encoding]::new($false)

$script:ExcludedDirSegments = [System.Collections.Generic.HashSet[string]]::new(
    [string[]]@('.git', '.worktrees', '.index', '.cursor', '.vscode', '.vs', '.idea', '.work', '.manus', 'temp', 'node_modules', 'dist', 'build', '__pycache__', '.venv'),
    [System.StringComparer]::OrdinalIgnoreCase
)

$script:ExcludedExactPaths = [System.Collections.Generic.HashSet[string]]::new(
    [string[]]@(
        'AGENTS.md',
        'CLAUDE.md',
        'GEMINI.md',
        '.github/copilot-instructions.md',
        'scripts/project-viewer.ps1',
        'scripts/project-viewer.html',
        'scripts/lib/ProjectCbrFx.psm1',
        'HANDOVER-DOSSIER.md',
        'MANIFEST.sha256',
        'HANDOVER-MANIFEST.json',
        'sbom.cdx.json',
        'UAT-SCRIPT.md',
        'ACCEPTANCE-ACT.md',
        'RELEASE-NOTES.md',
        'RETIRED-CHECKLIST.md'
    ),
    [System.StringComparer]::OrdinalIgnoreCase
)

$script:GeneratedHandoverFiles = [System.Collections.Generic.HashSet[string]]::new(
    [string[]]@(
        'HANDOVER-DOSSIER.md',
        'MANIFEST.sha256',
        'HANDOVER-MANIFEST.json',
        'sbom.cdx.json',
        'UAT-SCRIPT.md',
        'ACCEPTANCE-ACT.md',
        'RELEASE-NOTES.md',
        'RETIRED-CHECKLIST.md'
    ),
    [System.StringComparer]::OrdinalIgnoreCase
)

$script:ExcludedExtensions = [System.Collections.Generic.HashSet[string]]::new(
    [string[]]@('.pem', '.key', '.p12', '.pfx', '.jks', '.kdbx', '.sqlite', '.sqlite3', '.dump'),
    [System.StringComparer]::OrdinalIgnoreCase
)

$script:SaasExcludedDirSegments = [System.Collections.Generic.HashSet[string]]::new(
    [string[]]@('src', 'scripts', 'app', 'lib', 'cmd', 'pkg', 'internal', 'tests', 'test', '__tests__'),
    [System.StringComparer]::OrdinalIgnoreCase
)

$script:SaasExcludedExtensions = [System.Collections.Generic.HashSet[string]]::new(
    [string[]]@(
        '.ts', '.tsx', '.mts', '.cts',
        '.js', '.jsx', '.mjs', '.cjs',
        '.vue', '.svelte', '.astro',
        '.py', '.pyw', '.pyx', '.ipynb',
        '.go', '.dart', '.rs', '.zig', '.nim', '.cr', '.v', '.sol',
        '.cs', '.fs', '.fsx', '.fsi', '.vb',
        '.java', '.kt', '.kts', '.scala', '.groovy',
        '.swift', '.m', '.mm',
        '.c', '.cc', '.cpp', '.cxx', '.h', '.hh', '.hpp', '.hxx',
        '.rb', '.php', '.pl', '.pm', '.lua', '.r', '.jl',
        '.ex', '.exs', '.erl', '.hrl', '.hs', '.ml', '.mli', '.clj', '.cljs',
        '.ps1', '.psm1', '.psd1', '.sh', '.bash', '.zsh', '.bat', '.cmd',
        '.sql', '.proto', '.graphql', '.tf', '.tfvars', '.hcl'
    ),
    [System.StringComparer]::OrdinalIgnoreCase
)

$script:SaasAllowedTopDirs = [System.Collections.Generic.HashSet[string]]::new(
    [string[]]@('docs', 'runbooks', 'spec', 'contracts', 'design', 'intake', 'plan', 'client'),
    [System.StringComparer]::OrdinalIgnoreCase
)

$script:SaasAllowedRootFiles = [System.Collections.Generic.HashSet[string]]::new(
    [string[]]@(
        'README.md', 'CHANGELOG.md', 'SECURITY.md', 'LICENSE', 'LICENSE.md', 'LICENSE.txt', 'NOTICE',
        '.etalon.json', 'mise.toml', 'Dockerfile',
        'compose.yaml', 'compose.yml', 'compose.dev.yaml', 'compose.data.yaml', 'docker-compose.yaml', 'docker-compose.yml',
        'package.json', 'pnpm-lock.yaml', 'package-lock.json', 'yarn.lock', 'bun.lock', 'bun.lockb', '.npmrc',
        'pyproject.toml', 'uv.lock', 'poetry.lock', 'requirements.lock',
        'go.mod', 'go.sum', 'pubspec.yaml', 'pubspec.lock', 'Cargo.toml', 'Cargo.lock',
        'Directory.Packages.props', 'Directory.Build.props', 'packages.lock.json',
        '.gitignore', '.editorconfig', '.gitattributes', '.dockerignore',
        'G9-RELEASE-AUTH.md', 'G10-ACCEPTANCE-ACT.md'
    ),
    [System.StringComparer]::OrdinalIgnoreCase
)

$script:HandoverSecretPatterns = @(
    '\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}(?![A-Za-z0-9_-])',
    '\bgithub_pat_[A-Za-z0-9_]{20,}(?![A-Za-z0-9_-])',
    '\bsk-(?:proj|ant|svcacct)-[A-Za-z0-9_-]{20,}(?![A-Za-z0-9_-])',
    '\bglpat-[A-Za-z0-9_-]{20,}(?![A-Za-z0-9_-])',
    '\bhf_[A-Za-z0-9]{20,}(?![A-Za-z0-9_-])',
    '\b(?:AKIA|ASIA)[0-9A-Z]{16}\b',
    '\bnpm_[A-Za-z0-9]{20,}(?![A-Za-z0-9_-])',
    '\bAIza[0-9A-Za-z_-]{35}(?![A-Za-z0-9_-])',
    '\bxox[baprs]-[0-9A-Za-z-]{10,}(?![A-Za-z0-9_-])',
    '\b[sr]k_live_[0-9A-Za-z]{20,}(?![A-Za-z0-9_-])',
    '\bwhsec_[A-Za-z0-9]{20,}(?![A-Za-z0-9_-])',
    '-----BEGIN (?:RSA |EC |OPENSSH |ENCRYPTED |PGP |DSA )?PRIVATE KEY-----'
)

function Assert-HandoverLocalPath {
    param(
        [AllowEmptyString()][string]$Path,
        [bool]$MustExist = $false
    )

    if ([string]::IsNullOrWhiteSpace($Path) -or $Path.IndexOf([char]0) -ge 0) {
        throw 'KB2_INVALID_PATH'
    }
    if ($Path.StartsWith('\\', [StringComparison]::Ordinal) -or
        $Path.StartsWith('//', [StringComparison]::Ordinal) -or
        $Path.StartsWith('\\?\', [StringComparison]::Ordinal) -or
        $Path.StartsWith('\\.\', [StringComparison]::Ordinal)) {
        throw 'KB2_INVALID_PATH'
    }
    try {
        $resolved = [IO.Path]::GetFullPath($Path)
    } catch {
        throw 'KB2_INVALID_PATH'
    }
    if ($MustExist -and -not (Test-Path -LiteralPath $resolved)) {
        throw 'KB2_PATH_NOT_FOUND'
    }
    return $resolved
}

function Get-HandoverSha256Hex {
    param([Parameter(Mandatory)][AllowEmptyCollection()][byte[]]$Bytes)
    return [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($Bytes)).ToLowerInvariant()
}

function Get-HandoverFileSha256Hex {
    param([Parameter(Mandatory)][string]$FilePath)

    $sha = [Security.Cryptography.SHA256]::Create()
    try {
        $fs = [IO.File]::OpenRead($FilePath)
        try {
            return [Convert]::ToHexString($sha.ComputeHash($fs)).ToLowerInvariant()
        } finally {
            $fs.Dispose()
        }
    } finally {
        $sha.Dispose()
    }
}

function Test-HandoverGitAncestor {
    param([Parameter(Mandatory)][string]$Path)

    $cursor = [IO.Path]::GetFullPath($Path)
    while (-not [string]::IsNullOrWhiteSpace($cursor)) {
        if ((Test-Path -LiteralPath (Join-Path $cursor '.git')) -or
            ((Test-Path -LiteralPath (Join-Path $cursor 'HEAD') -PathType Leaf) -and
             (Test-Path -LiteralPath (Join-Path $cursor 'objects') -PathType Container))) {
            return $true
        }
        $parent = Split-Path -Parent $cursor
        if ($parent -eq $cursor) { break }
        $cursor = $parent
    }
    return $false
}

function Invoke-HandoverCleanGit {
    param(
        [Parameter(Mandatory)][string]$WorkingDirectory,
        [Parameter(Mandatory)][string[]]$Arguments
    )

    $gitCmd = Get-Command git -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($null -eq $gitCmd) {
        return [pscustomobject]@{ ExitCode = 127; StdOut = ''; StdErr = 'git not found' }
    }
    $psi = [Diagnostics.ProcessStartInfo]::new($gitCmd.Source)
    $psi.UseShellExecute = $false
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.StandardOutputEncoding = $script:HandoverUtf8
    $psi.StandardErrorEncoding = $script:HandoverUtf8
    foreach ($k in @($psi.Environment.Keys)) {
        if ($k.StartsWith('GIT_', [StringComparison]::OrdinalIgnoreCase)) { $null = $psi.Environment.Remove($k) }
    }
    $psi.Environment['GCM_INTERACTIVE'] = 'never'
    $psi.Environment['LC_ALL'] = 'C'
    foreach ($a in (@('--no-pager', '--no-optional-locks', '--no-replace-objects', '-C', $WorkingDirectory) + $Arguments)) {
        $psi.ArgumentList.Add($a)
    }
    $proc = [Diagnostics.Process]::Start($psi)
    $outTask = $proc.StandardOutput.ReadToEndAsync()
    $errTask = $proc.StandardError.ReadToEndAsync()
    if (-not $proc.WaitForExit(15000)) {
        try { if (-not $proc.HasExited) { $proc.Kill($true) } } catch {}
        $proc.Dispose()
        return [pscustomobject]@{ ExitCode = 124; StdOut = ''; StdErr = 'git timeout' }
    }
    $out = $outTask.GetAwaiter().GetResult()
    $err = $errTask.GetAwaiter().GetResult()
    $code = $proc.ExitCode
    $proc.Dispose()
    return [pscustomobject]@{ ExitCode = $code; StdOut = $out; StdErr = $err }
}

function Resolve-HandoverProjectName {
    param(
        [Parameter(Mandatory)][string]$ProjectRoot,
        [string]$ExplicitName
    )

    if (-not [string]::IsNullOrWhiteSpace($ExplicitName)) {
        return (($ExplicitName -replace '[^A-Za-z0-9._-]+', '-').Trim('-'))
    }
    $etalonPath = Join-Path $ProjectRoot '.etalon.json'
    if ([IO.File]::Exists($etalonPath)) {
        try {
            $et = [IO.File]::ReadAllText($etalonPath, $script:HandoverUtf8) | ConvertFrom-Json -AsHashtable
            if ($et -and $et.ContainsKey('name') -and -not [string]::IsNullOrWhiteSpace([string]$et['name'])) {
                $cleaned = ([string]$et['name'] -replace '[^A-Za-z0-9._-]+', '-').Trim('-')
                if (-not [string]::IsNullOrWhiteSpace($cleaned)) { return $cleaned }
            }
        } catch {}
    }
    $leaf = Split-Path -Leaf $ProjectRoot
    $safe = ($leaf -replace '[^A-Za-z0-9._-]+', '-').Trim('-')
    if ([string]::IsNullOrWhiteSpace($safe)) { return 'project' }
    return $safe
}

function Test-HandoverExcludedPath {
    param([Parameter(Mandatory)][string]$RelPath)

    $norm = $RelPath.Replace('\', '/')
    if ($script:ExcludedExactPaths.Contains($norm)) { return $true }
    if ($norm.Equals('data/knowledge/inbox', [StringComparison]::OrdinalIgnoreCase) -or
        $norm.StartsWith('data/knowledge/inbox/', [StringComparison]::OrdinalIgnoreCase)) {
        return $true
    }

    $segments = $norm.Split('/')
    for ($i = 0; $i -lt ($segments.Length - 1); $i++) {
        if ($script:ExcludedDirSegments.Contains($segments[$i])) { return $true }
    }

    $leaf = $segments[-1]
    if ($leaf.Equals('.env', [StringComparison]::OrdinalIgnoreCase) -or
        $leaf.StartsWith('.env.', [StringComparison]::OrdinalIgnoreCase)) {
        return $true
    }

    $ext = [IO.Path]::GetExtension($leaf)
    if (-not [string]::IsNullOrEmpty($ext) -and $script:ExcludedExtensions.Contains($ext)) {
        return $true
    }

    return $false
}

function Test-HandoverSaasAllowedPath {
    param([Parameter(Mandatory)][string]$RelPath)

    $norm = $RelPath.Replace('\', '/').TrimStart('/')
    $segments = $norm.Split('/')
    if ($segments.Length -eq 0 -or [string]::IsNullOrWhiteSpace($segments[-1])) { return $false }

    $ext = [IO.Path]::GetExtension($segments[-1])
    if (-not [string]::IsNullOrEmpty($ext) -and $script:SaasExcludedExtensions.Contains($ext)) {
        return $false
    }
    for ($i = 0; $i -lt ($segments.Length - 1); $i++) {
        if ($script:SaasExcludedDirSegments.Contains($segments[$i])) { return $false }
    }

    if ($segments.Length -eq 1) {
        return ($script:GeneratedHandoverFiles.Contains($segments[0]) -or $script:SaasAllowedRootFiles.Contains($segments[0]))
    }

    return $script:SaasAllowedTopDirs.Contains($segments[0])
}

function Test-HandoverSaasSourcePath {
    param([Parameter(Mandatory)][string]$RelPath)
    return (-not (Test-HandoverSaasAllowedPath -RelPath $RelPath))
}

function Get-HandoverTextEncodingKind {
    param([Parameter(Mandatory)][AllowEmptyCollection()][byte[]]$SampleBytes)

    if ($SampleBytes.Length -eq 0) { return 'empty' }
    $hasUtf16LeBom = ($SampleBytes.Length -ge 2 -and $SampleBytes[0] -eq 0xFF -and $SampleBytes[1] -eq 0xFE -and -not ($SampleBytes.Length -ge 4 -and $SampleBytes[2] -eq 0x00 -and $SampleBytes[3] -eq 0x00))
    $hasUtf16BeBom = ($SampleBytes.Length -ge 2 -and $SampleBytes[0] -eq 0xFE -and $SampleBytes[1] -eq 0xFF)
    if ($hasUtf16LeBom) { return 'utf16le-bom' }
    if ($hasUtf16BeBom) { return 'utf16be-bom' }
    if ([Array]::IndexOf($SampleBytes, [byte]0) -ge 0) {
        if ($SampleBytes.Length -ge 4) {
            $sample = [Math]::Min($SampleBytes.Length, 256)
            $evenNull = 0; $oddNull = 0; $pairs = 0
            for ($i = 0; $i -lt ($sample - 1); $i += 2) {
                $pairs++
                if ($SampleBytes[$i] -eq 0) { $evenNull++ }
                if ($SampleBytes[$i + 1] -eq 0) { $oddNull++ }
            }
            if ($pairs -gt 0 -and $oddNull -ge [Math]::Ceiling($pairs * 0.7) -and $evenNull -le 1) {
                return 'utf16le'
            }
            if ($pairs -gt 0 -and $evenNull -ge [Math]::Ceiling($pairs * 0.7) -and $oddNull -le 1) {
                return 'utf16be'
            }
        }
        return 'binary'
    }
    return 'utf8'
}

function Assert-HandoverTextNoSecrets {
    param(
        [Parameter(Mandatory)][string]$RelPath,
        [AllowEmptyString()][string]$Text
    )
    if ([string]::IsNullOrEmpty($Text)) { return }
    foreach ($pat in $script:HandoverSecretPatterns) {
        if ($Text -cmatch $pat) {
            throw "HANDOVER_SECRET_DETECTED:$RelPath"
        }
    }
}

function Decode-HandoverSecretChunk {
    param(
        [Parameter(Mandatory)][string]$EncodingKind,
        [Parameter(Mandatory)][byte[]]$ChunkBytes,
        [int]$Count,
        [bool]$IsFirstChunk
    )
    if ($Count -le 0) { return '' }
    switch ($EncodingKind) {
        'utf16le-bom' {
            $off = if ($IsFirstChunk -and $Count -ge 2) { 2 } else { 0 }
            $len = ($Count - $off) - (($Count - $off) % 2)
            if ($len -le 0) { return '' }
            return [Text.Encoding]::Unicode.GetString($ChunkBytes, $off, $len)
        }
        'utf16be-bom' {
            $off = if ($IsFirstChunk -and $Count -ge 2) { 2 } else { 0 }
            $len = ($Count - $off) - (($Count - $off) % 2)
            if ($len -le 0) { return '' }
            return [Text.Encoding]::BigEndianUnicode.GetString($ChunkBytes, $off, $len)
        }
        'utf16le' {
            $len = $Count - ($Count % 2)
            if ($len -le 0) { return '' }
            return [Text.Encoding]::Unicode.GetString($ChunkBytes, 0, $len)
        }
        'utf16be' {
            $len = $Count - ($Count % 2)
            if ($len -le 0) { return '' }
            return [Text.Encoding]::BigEndianUnicode.GetString($ChunkBytes, 0, $len)
        }
        default {
            try {
                return $script:HandoverUtf8.GetString($ChunkBytes, 0, $Count)
            } catch {
                return $script:HandoverUtf8Lossy.GetString($ChunkBytes, 0, $Count)
            }
        }
    }
}

function Assert-HandoverFileNoSecrets {
    param(
        [Parameter(Mandatory)][string]$RelPath,
        [Parameter(Mandatory)][string]$FilePath
    )
    $fs = [IO.File]::OpenRead($FilePath)
    try {
        if ($fs.Length -eq 0) { return }
        $chunkSize = 262144
        $overlap = 512
        $buf = [byte[]]::new($chunkSize + $overlap)
        $carryLen = 0
        $isFirst = $true
        $encKind = $null
        while ($true) {
            $read = $fs.Read($buf, $carryLen, $chunkSize)
            if ($read -le 0) { break }
            $total = $carryLen + $read
            if ($isFirst) {
                $sampleLen = [Math]::Min($total, 256)
                $sample = [byte[]]::new($sampleLen)
                [Array]::Copy($buf, 0, $sample, 0, $sampleLen)
                $encKind = Get-HandoverTextEncodingKind -SampleBytes $sample
                if ($encKind -ceq 'binary' -or $encKind -ceq 'empty') { return }
            }
            $txt = Decode-HandoverSecretChunk -EncodingKind $encKind -ChunkBytes $buf -Count $total -IsFirstChunk $isFirst
            Assert-HandoverTextNoSecrets -RelPath $RelPath -Text $txt
            $isFirst = $false
            if ($read -lt $chunkSize) { break }
            $nextCarry = [Math]::Min($overlap, $total)
            if ($encKind.StartsWith('utf16')) { $nextCarry = $nextCarry - ($nextCarry % 2) }
            [Array]::Copy($buf, $total - $nextCarry, $buf, 0, $nextCarry)
            $carryLen = $nextCarry
        }
    } finally {
        $fs.Dispose()
    }
}

function Assert-HandoverNoSecrets {
    param(
        [Parameter(Mandatory)][string]$RelPath,
        [Parameter(Mandatory)][AllowEmptyCollection()][byte[]]$Bytes
    )

    if ($Bytes.Length -eq 0) { return }
    $encKind = Get-HandoverTextEncodingKind -SampleBytes $Bytes
    if ($encKind -ceq 'binary' -or $encKind -ceq 'empty') { return }
    $text = Decode-HandoverSecretChunk -EncodingKind $encKind -ChunkBytes $Bytes -Count $Bytes.Length -IsFirstChunk $true
    Assert-HandoverTextNoSecrets -RelPath $RelPath -Text $text
}

function New-DfUatScript {
    <#
    .SYNOPSIS
    Generates deterministic client UAT test script (UAT-SCRIPT.md) and formal Acceptance Act (ACCEPTANCE-ACT.md) from spec/spec.md and Gherkin .feature files.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ProjectRoot,
        [string]$ProjectName,
        [string]$OutPath,
        [string]$AcceptanceActOutPath
    )

    $srcRoot = Assert-HandoverLocalPath -Path $ProjectRoot -MustExist $true
    if (-not [IO.Directory]::Exists($srcRoot)) { throw 'HANDOVER_SOURCE_NOT_DIR' }
    $projName = Resolve-HandoverProjectName -ProjectRoot $srcRoot -ExplicitName $ProjectName

    $specCandidates = @((Join-Path $srcRoot 'spec/spec.md'), (Join-Path $srcRoot 'SPEC.md'))
    $specPath = $specCandidates | Where-Object { [IO.File]::Exists($_) } | Select-Object -First 1

    $reqIds = [Collections.Generic.List[string]]::new()
    $reqSet = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    $linkedReqSet = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    $unknownReqSet = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    $unsupportedSyntax = [Collections.Generic.List[string]]::new()
    $reqSummaries = @{}

    if (-not [string]::IsNullOrWhiteSpace($specPath)) {
        $specLines = ([IO.File]::ReadAllText($specPath, $script:HandoverUtf8) -replace "`r`n", "`n") -split "`n"
        foreach ($ln in $specLines) {
            $ms = [regex]::Matches($ln, '\b((?:FR|NFR|SR|DR|IR|UI)-\d{3,4})\b')
            foreach ($m in $ms) {
                $rid = $m.Groups[1].Value.ToUpperInvariant()
                if ($reqSet.Add($rid)) {
                    $reqIds.Add($rid)
                    $cleanLn = (($ln -replace '^[#>*`\-\s]+', '') -replace '\|', ' ' -replace '\s+', ' ').Trim()
                    if ($cleanLn.Length -gt 120) { $cleanLn = $cleanLn.Substring(0, 117) + '...' }
                    $reqSummaries[$rid] = $cleanLn
                }
            }
        }
    }

    $scenarios = [Collections.Generic.List[hashtable]]::new()
    $acceptDir = Join-Path $srcRoot 'spec/acceptance'
    if ([IO.Directory]::Exists($acceptDir)) {
        $featFiles = @(Get-ChildItem -LiteralPath $acceptDir -Filter '*.feature' -File | Sort-Object Name)
        foreach ($ff in $featFiles) {
            $lines = ([IO.File]::ReadAllText($ff.FullName, $script:HandoverUtf8) -replace "`r`n", "`n") -split "`n"
            $featureTags = [Collections.Generic.List[string]]::new()
            $pendingTags = [Collections.Generic.List[string]]::new()
            $current = $null
            foreach ($raw in $lines) {
                $t = $raw.Trim()
                if ([string]::IsNullOrWhiteSpace($t) -or $t.StartsWith('#')) { continue }
                if ($t.StartsWith('@')) {
                    foreach ($tagTok in ($t -split '\s+')) {
                        if ($tagTok.StartsWith('@') -and $tagTok.Length -gt 1) { $pendingTags.Add($tagTok.Substring(1)) }
                    }
                    continue
                }
                if ($t -match '^Feature\s*:') {
                    $featureTags.Clear()
                    foreach ($pt in $pendingTags) { $featureTags.Add($pt) }
                    $pendingTags.Clear()
                    continue
                }
                if ($t -match '^Examples\s*:') {
                    $unsupportedSyntax.Add("$($ff.Name):Examples")
                    continue
                }
                if ($t -match '^(Scenario Outline|Scenario)\s*:\s*(.+)$') {
                    if ($Matches[1] -ceq 'Scenario Outline') {
                        $unsupportedSyntax.Add("$($ff.Name):Scenario Outline:$($Matches[2].Trim())")
                    }
                    if ($null -ne $current) { $scenarios.Add($current) }
                    $title = $Matches[2].Trim()
                    $scenReqRefs = [Collections.Generic.List[string]]::new()
                    foreach ($tg in $pendingTags) {
                        if ($tg -match '^((?:FR|NFR|SR|DR|IR|UI)-\d{3,4})$') {
                            $up = $Matches[1].ToUpperInvariant()
                            if ($scenReqRefs -cnotcontains $up) { $scenReqRefs.Add($up) }
                        }
                    }
                    if ($scenReqRefs.Count -eq 0) {
                        foreach ($ft in $featureTags) {
                            if ($ft -match '^((?:FR|NFR|SR|DR|IR|UI)-\d{3,4})$') {
                                $up = $Matches[1].ToUpperInvariant()
                                if ($scenReqRefs -cnotcontains $up) { $scenReqRefs.Add($up) }
                            }
                        }
                    }
                    if ($scenReqRefs.Count -eq 0 -and $title -match '\b((?:FR|NFR|SR|DR|IR|UI)-\d{3,4})\b') {
                        $scenReqRefs.Add($Matches[1].ToUpperInvariant())
                    }
                    $effectiveTags = [Collections.Generic.List[string]]::new()
                    foreach ($ft in $featureTags) { if ($effectiveTags -cnotcontains $ft) { $effectiveTags.Add($ft) } }
                    foreach ($pt in $pendingTags) { if ($effectiveTags -cnotcontains $pt) { $effectiveTags.Add($pt) } }
                    foreach ($rr in $scenReqRefs) {
                        if ($reqSet.Contains($rr)) {
                            [void]$linkedReqSet.Add($rr)
                        } else {
                            [void]$unknownReqSet.Add($rr)
                        }
                    }
                    $reqRef = if ($scenReqRefs.Count -gt 0) { $scenReqRefs[0] } else { 'GENERAL' }
                    $current = [ordered]@{
                        id       = ''
                        reqId    = $reqRef
                        reqIds   = @($scenReqRefs)
                        source   = $ff.Name
                        title    = $title
                        tags     = @($effectiveTags)
                        steps    = [Collections.Generic.List[string]]::new()
                        expected = ''
                    }
                    $pendingTags.Clear()
                    continue
                }
                if ($null -ne $current -and $t -match '^(?:Given|When|Then|And|But)\b') {
                    $current.steps.Add($t)
                    if ($t -match '^(?:Then)\s+(.+)$') {
                        $current.expected = $Matches[1].Trim()
                    }
                }
            }
            if ($null -ne $current) { $scenarios.Add($current) }
        }
    }

    if ($scenarios.Count -eq 0) {
        if ($reqIds.Count -gt 0) {
            foreach ($rid in $reqIds) {
                $desc = if ($reqSummaries.ContainsKey($rid)) { [string]$reqSummaries[$rid] } else { "Verify $rid behavior in clean-room environment" }
                $scenarios.Add([ordered]@{
                    id       = ''
                    reqId    = $rid
                    reqIds   = @($rid)
                    source   = 'spec/spec.md (draft-stub)'
                    title    = "Draft stub: verify requirement $rid"
                    tags     = @($rid)
                    steps    = [Collections.Generic.List[string]]::new([string[]]@("Given a clean deployment of $projName", "When exercising $rid ($desc)", "Then requirement $rid passes without P0/P1 defects"))
                    expected = "Requirement $rid passes without P0/P1 defects"
                })
            }
        } else {
            $scenarios.Add([ordered]@{
                id       = ''
                reqId    = 'SMOKE-001'
                reqIds   = @()
                source   = 'baseline (draft-stub)'
                title    = 'Verify clean-room build and healthcheck'
                tags     = @('smoke')
                steps    = [Collections.Generic.List[string]]::new([string[]]@("Given $projName is extracted from the handover archive", 'When installation and smoke checks execute', 'Then the application starts and passes baseline verification'))
                expected = 'Application starts cleanly and passes smoke checks'
            })
        }
    }

    $unlinkedRequirements = @($reqIds | Where-Object { -not $linkedReqSet.Contains($_) })
    $linkedKnownCount = @($reqIds | Where-Object { $linkedReqSet.Contains($_) }).Count
    $unknownReqList = @($unknownReqSet | Sort-Object)

    for ($i = 0; $i -lt $scenarios.Count; $i++) {
        $acId = 'UAT-{0:D3}' -f ($i + 1)
        $scenarios[$i].id = $acId
        if ([string]::IsNullOrWhiteSpace([string]$scenarios[$i].expected)) {
            $scenarios[$i].expected = 'Observed output matches documented specification without errors'
        }
    }

    $bt = '`'
    $uatLines = [Collections.Generic.List[string]]::new()
    $uatLines.Add("# User Acceptance Testing (UAT) Script: $projName")
    $uatLines.Add('')
    $uatLines.Add("- **Gate:** $($bt)G10 (Client Acceptance & Sign-Off)$($bt)")
    $uatLines.Add("- **Requirements Defined:** $($reqIds.Count)")
    $uatLines.Add("- **Requirements Linked:** $linkedKnownCount / $($reqIds.Count)")
    $uatLines.Add("- **Requirements Executed:** 0 / $($reqIds.Count) (NOT_RUN)")
    $uatLines.Add("- **Requirements Accepted:** 0 / $($reqIds.Count)")
    if ($unlinkedRequirements.Count -gt 0) {
        $uatLines.Add("- **Unlinked Requirements:** $($unlinkedRequirements -join ', ')")
    }
    if ($unknownReqList.Count -gt 0) {
        $uatLines.Add("- **Unknown Requirement Tags:** $($unknownReqList -join ', ')")
    }
    if ($unsupportedSyntax.Count -gt 0) {
        $uatLines.Add("- **Unsupported Gherkin Syntax:** $($unsupportedSyntax -join ', ')")
    }
    $uatLines.Add("- **Acceptance Scenarios:** $($scenarios.Count)")
    $uatLines.Add('- **Sign-Off Rule:** Zero open **P0** (blocker) or **P1** (critical) defects allowed before Final Sign-Off.')
    $uatLines.Add('')
    $uatLines.Add('## Scenarios')
    $uatLines.Add('')
    foreach ($sc in $scenarios) {
        $uatLines.Add("### $($sc.id) [$($sc.reqId)] $($sc.title)")
        $uatLines.Add("- **Source:** $($bt)$($sc.source)$($bt)")
        foreach ($st in $sc.steps) {
            $uatLines.Add("  - $st")
        }
        $uatLines.Add("- **Expected Outcome:** $($sc.expected)")
        $uatLines.Add('')
    }
    $uatMd = (($uatLines -join "`n").TrimEnd("`n") + "`n")

    $actLines = [Collections.Generic.List[string]]::new()
    $actLines.Add("# Client Acceptance Act (Gate G10): $projName")
    $actLines.Add('')
    $actLines.Add('- **Verification Policy:** Complete every row during UAT (`G6` internal QA must pass before client `G10`). Any `FAIL` with severity `P0` or `P1` blocks sign-off until remediated.')
    $actLines.Add('')
    $actLines.Add('| AC ID | Req ID | Scenario | Expected | Actual | Status | Defect Severity (P0-P3) |')
    $actLines.Add('| --- | --- | --- | --- | --- | --- | --- |')
    foreach ($sc in $scenarios) {
        $titleCell = ([string]$sc.title -replace '\|', '/').Trim()
        $expCell = ([string]$sc.expected -replace '\|', '/').Trim()
        $actLines.Add("| $($sc.id) | $($sc.reqId) | $titleCell | $expCell | _TBD_ | PENDING | NONE |")
    }
    $actLines.Add('')
    $actLines.Add('## Formal Sign-Off')
    $actLines.Add('')
    $actLines.Add('- **Customer Representative:** ________________________  Date: ____________')
    $actLines.Add('- **Delivery Lead:** _______________________________  Date: ____________')
    $actLines.Add('- **Decision:** [ ] ACCEPTED   [ ] ACCEPTED WITH P2/P3 BACKLOG   [ ] REJECTED (P0/P1 FOUND)')
    $actMd = (($actLines -join "`n").TrimEnd("`n") + "`n")

    $writtenUat = $null
    if (-not [string]::IsNullOrWhiteSpace($OutPath)) {
        $writtenUat = Assert-HandoverLocalPath -Path $OutPath -MustExist $false
        $pDir = Split-Path -Parent $writtenUat
        if (-not [string]::IsNullOrWhiteSpace($pDir) -and -not [IO.Directory]::Exists($pDir)) {
            [void][IO.Directory]::CreateDirectory($pDir)
        }
        [IO.File]::WriteAllBytes($writtenUat, $script:HandoverUtf8.GetBytes($uatMd))
    }

    $writtenAct = $null
    if (-not [string]::IsNullOrWhiteSpace($AcceptanceActOutPath)) {
        $writtenAct = Assert-HandoverLocalPath -Path $AcceptanceActOutPath -MustExist $false
        $aDir = Split-Path -Parent $writtenAct
        if (-not [string]::IsNullOrWhiteSpace($aDir) -and -not [IO.Directory]::Exists($aDir)) {
            [void][IO.Directory]::CreateDirectory($aDir)
        }
        [IO.File]::WriteAllBytes($writtenAct, $script:HandoverUtf8.GetBytes($actMd))
    }

    return [pscustomobject][ordered]@{
        status                = 'ok'
        projectName           = $projName
        requirementCount      = $reqIds.Count
        requirementsDefined   = $reqIds.Count
        requirementsLinked    = $linkedKnownCount
        requirementsExecuted  = 0
        requirementsAccepted  = 0
        unlinkedRequirements  = @($unlinkedRequirements)
        unknownRequirements   = @($unknownReqList)
        unsupportedSyntax     = @($unsupportedSyntax)
        scenarioCount         = $scenarios.Count
        requirementIds        = @($reqIds)
        scenarios             = @($scenarios)
        uatMarkdown           = $uatMd
        acceptanceActMarkdown = $actMd
        uatPath               = $writtenUat
        acceptanceActPath     = $writtenAct
    }
}

function New-DfReleaseNotes {
    <#
    .SYNOPSIS
    Generates structured client-facing RELEASE-NOTES.md grouped by Conventional Commits categories.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ProjectRoot,
        [string]$ProjectName,
        [string]$Version = 'Unreleased',
        [string]$SinceTag,
        [string]$CommitSha,
        [AllowEmptyCollection()][string[]]$CommitMessages = @(),
        [ValidateRange(1, 500)][int]$MaxCommits = 100,
        [string]$OutPath
    )

    $srcRoot = Assert-HandoverLocalPath -Path $ProjectRoot -MustExist $true
    if (-not [IO.Directory]::Exists($srcRoot)) { throw 'HANDOVER_SOURCE_NOT_DIR' }
    $projName = Resolve-HandoverProjectName -ProjectRoot $srcRoot -ExplicitName $ProjectName

    $msgs = [Collections.Generic.List[string]]::new()
    if ($null -ne $CommitMessages -and @($CommitMessages).Count -gt 0) {
        foreach ($cm in $CommitMessages) {
            if (-not [string]::IsNullOrWhiteSpace($cm)) { $msgs.Add($cm.Trim()) }
        }
    } else {
        $targetRef = if (-not [string]::IsNullOrWhiteSpace($CommitSha)) { $CommitSha } else { 'HEAD' }
        $gitArgs = @('log', $targetRef, '-n', ([string]$MaxCommits), '--pretty=format:%s')
        if (-not [string]::IsNullOrWhiteSpace($SinceTag)) {
            $gitArgs = @('log', "$SinceTag..$targetRef", '-n', ([string]$MaxCommits), '--pretty=format:%s')
        }
        $gRes = Invoke-HandoverCleanGit -WorkingDirectory $srcRoot -Arguments $gitArgs
        if ($gRes.ExitCode -eq 0 -and -not [string]::IsNullOrWhiteSpace($gRes.StdOut)) {
            foreach ($ln in (($gRes.StdOut -replace "`r`n", "`n") -split "`n")) {
                if (-not [string]::IsNullOrWhiteSpace($ln)) { $msgs.Add($ln.Trim()) }
            }
        }
    }

    $breaking = [Collections.Generic.List[string]]::new()
    $features = [Collections.Generic.List[string]]::new()
    $fixes = [Collections.Generic.List[string]]::new()
    $security = [Collections.Generic.List[string]]::new()
    $perf = [Collections.Generic.List[string]]::new()
    $docs = [Collections.Generic.List[string]]::new()
    $other = [Collections.Generic.List[string]]::new()

    foreach ($msg in $msgs) {
        $isBreaking = ($msg -cmatch 'BREAKING[\s-]CHANGE')
        if ($msg -match '^(feat|fix|perf|security|docs|refactor|test|ci|build|chore)(?:\(([^)]+)\))?(!)?:\s*(.+)$') {
            $kind = $Matches[1].ToLowerInvariant()
            $scope = $Matches[2]
            $bang = $Matches[3]
            $desc = $Matches[4].Trim()
            if ($bang -ceq '!') { $isBreaking = $true }
            $entry = if (-not [string]::IsNullOrWhiteSpace($scope)) { "**${scope}:** $desc" } else { $desc }
            if ($isBreaking) { $breaking.Add($entry) }
            switch ($kind) {
                'feat'     { $features.Add($entry) }
                'fix'      { $fixes.Add($entry) }
                'security' { $security.Add($entry) }
                'perf'     { $perf.Add($entry) }
                'docs'     { $docs.Add($entry) }
                default    { $other.Add($entry) }
            }
        } else {
            if ($isBreaking) { $breaking.Add($msg) }
            $other.Add($msg)
        }
    }

    $lines = [Collections.Generic.List[string]]::new()
    $lines.Add("# Release Notes: $projName ($Version)")
    $lines.Add('')
    $lines.Add("- **Total Commits Analyzed:** $($msgs.Count)")
    $lines.Add("- **Breaking Changes:** $($breaking.Count)")
    $lines.Add('')

    $sections = @(
        @{ title = '## Breaking Changes'; items = $breaking },
        @{ title = '## Features'; items = $features },
        @{ title = '## Fixes'; items = $fixes },
        @{ title = '## Security'; items = $security },
        @{ title = '## Performance'; items = $perf },
        @{ title = '## Documentation'; items = $docs },
        @{ title = '## Maintenance & Other'; items = $other }
    )
    $anySection = $false
    foreach ($sec in $sections) {
        if ($sec.items.Count -gt 0) {
            $anySection = $true
            $lines.Add($sec.title)
            $lines.Add('')
            foreach ($it in $sec.items) {
                $lines.Add("- $it")
            }
            $lines.Add('')
        }
    }
    if (-not $anySection) {
        $lines.Add('## Summary')
        $lines.Add('')
        $lines.Add('- Initial packaged release exported for client delivery.')
        $lines.Add('')
    }

    $md = (($lines -join "`n").TrimEnd("`n") + "`n")
    $writtenOut = $null
    if (-not [string]::IsNullOrWhiteSpace($OutPath)) {
        $writtenOut = Assert-HandoverLocalPath -Path $OutPath -MustExist $false
        $pDir = Split-Path -Parent $writtenOut
        if (-not [string]::IsNullOrWhiteSpace($pDir) -and -not [IO.Directory]::Exists($pDir)) {
            [void][IO.Directory]::CreateDirectory($pDir)
        }
        [IO.File]::WriteAllBytes($writtenOut, $script:HandoverUtf8.GetBytes($md))
    }

    return [pscustomobject][ordered]@{
        status        = 'ok'
        projectName   = $projName
        version       = $Version
        totalCommits  = $msgs.Count
        breakingCount = $breaking.Count
        counts        = [ordered]@{
            breaking = $breaking.Count
            feat     = $features.Count
            fix      = $fixes.Count
            security = $security.Count
            perf     = $perf.Count
            docs     = $docs.Count
            other    = $other.Count
        }
        markdown      = $md
        outPath       = $writtenOut
    }
}

function Add-CleanRoomFinding {
    param(
        [Parameter(Mandatory)]$Findings,
        [Parameter(Mandatory)][ValidateSet('ERROR', 'WARN')][string]$Severity,
        [Parameter(Mandatory)][string]$Code,
        [AllowEmptyString()][string]$Target = '',
        [Parameter(Mandatory)][string]$Message
    )
    $Findings.Add([ordered]@{
        severity = $Severity
        code     = $Code
        target   = $Target
        message  = $Message
    })
}

function Test-HandoverZipEocdMaxEntries {
    param(
        [Parameter(Mandatory)][IO.Stream]$Stream,
        [int]$MaxEntries
    )

    [long]$fileLen = $Stream.Length
    if ($fileLen -lt 22) {
        return 'Archive is too small or missing ZIP End-of-Central-Directory (EOCD) record.'
    }
    $tailSize = [int][Math]::Min($fileLen, 65557L)
    $tailOffset = $fileLen - $tailSize
    $Stream.Position = $tailOffset
    $tail = [byte[]]::new($tailSize)
    $off = 0
    while ($off -lt $tailSize) {
        $r = $Stream.Read($tail, $off, $tailSize - $off)
        if ($r -le 0) { break }
        $off += $r
    }
    if ($off -lt 22) {
        return 'Archive EOCD tail could not be read.'
    }

    $eocdIdx = -1
    for ($i = $off - 22; $i -ge 0; $i--) {
        if ($tail[$i] -eq 0x50 -and $tail[$i + 1] -eq 0x4B -and $tail[$i + 2] -eq 0x05 -and $tail[$i + 3] -eq 0x06) {
            $commentLen = [BitConverter]::ToUInt16($tail, $i + 20)
            if (($i + 22 + $commentLen) -eq $off) {
                $eocdIdx = $i
                break
            }
        }
    }
    if ($eocdIdx -lt 0) {
        return 'Archive is missing a valid ZIP End-of-Central-Directory (EOCD) record.'
    }

    [long]$eocdAbs = $tailOffset + $eocdIdx
    [long]$expectedBoundary = $eocdAbs
    [long]$eocdEntries = [BitConverter]::ToUInt16($tail, $eocdIdx + 10)
    [long]$cdSize = [BitConverter]::ToUInt32($tail, $eocdIdx + 12)
    [long]$cdOffset = [BitConverter]::ToUInt32($tail, $eocdIdx + 16)

    $hasZ64Locator = $false
    if ($eocdAbs -ge 20) {
        $Stream.Position = $eocdAbs - 20
        $loc = [byte[]]::new(20)
        $lr = 0
        while ($lr -lt 20) {
            $r = $Stream.Read($loc, $lr, 20 - $lr)
            if ($r -le 0) { break }
            $lr += $r
        }
        if ($lr -eq 20 -and $loc[0] -eq 0x50 -and $loc[1] -eq 0x4B -and $loc[2] -eq 0x06 -and $loc[3] -eq 0x07) {
            $hasZ64Locator = $true
            [long]$z64LocAbs = $eocdAbs - 20L
            [long]$z64Off = [BitConverter]::ToInt64($loc, 8)
            if ($z64LocAbs -lt 56L -or $z64Off -lt 0L -or $z64Off -gt ($z64LocAbs - 56L)) {
                return 'Archive has malformed ZIP64 End-of-Central-Directory offset.'
            }
            $Stream.Position = $z64Off
            $z64 = [byte[]]::new(56)
            $zr = 0
            while ($zr -lt 56) {
                $r = $Stream.Read($z64, $zr, 56 - $zr)
                if ($r -le 0) { break }
                $zr += $r
            }
            if ($zr -ne 56 -or $z64[0] -ne 0x50 -or $z64[1] -ne 0x4B -or $z64[2] -ne 0x06 -or $z64[3] -ne 0x06) {
                return 'Archive has invalid ZIP64 End-of-Central-Directory record.'
            }
            [long]$z64RecSize = [BitConverter]::ToInt64($z64, 4)
            [long]$z64Avail = $z64LocAbs - $z64Off - 12L
            if ($z64RecSize -lt 44L -or $z64RecSize -ne $z64Avail) {
                return 'Archive has invalid ZIP64 End-of-Central-Directory record size.'
            }
            $eocdEntries = [BitConverter]::ToInt64($z64, 32)
            $cdSize = [BitConverter]::ToInt64($z64, 40)
            $cdOffset = [BitConverter]::ToInt64($z64, 48)
            $expectedBoundary = $z64Off
        }
    }

    if (-not $hasZ64Locator -and ($eocdEntries -eq 0xFFFF -or $cdSize -eq 0xFFFFFFFFL -or $cdOffset -eq 0xFFFFFFFFL)) {
        return 'Archive requires ZIP64 End-of-Central-Directory locator.'
    }

    if ($eocdEntries -lt 0 -or $cdSize -lt 0 -or $cdOffset -lt 0) {
        return 'Archive central directory metadata contains negative values.'
    }

    if ($eocdEntries -gt $MaxEntries) {
        return "Archive EOCD declares $eocdEntries entries, exceeding maxEntries limit ($MaxEntries)."
    }

    if ($cdOffset -gt $expectedBoundary -or $cdSize -gt ($expectedBoundary - $cdOffset)) {
        return 'Archive central directory offset or size is out of bounds.'
    }

    [long]$cdEnd = $cdOffset + $cdSize
    $Stream.Position = $cdOffset
    $hdr = [byte[]]::new(46)
    [long]$cdCount = 0
    while ($Stream.Position -lt $cdEnd) {
        if (($cdEnd - $Stream.Position) -lt 46) {
            return 'Archive central directory entry is truncated.'
        }
        $hr = 0
        while ($hr -lt 46) {
            $r = $Stream.Read($hdr, $hr, 46 - $hr)
            if ($r -le 0) { break }
            $hr += $r
        }
        if ($hr -lt 46) {
            return 'Archive central directory entry could not be read.'
        }
        if ($hdr[0] -ne 0x50 -or $hdr[1] -ne 0x4B -or $hdr[2] -ne 0x01 -or $hdr[3] -ne 0x02) {
            return 'Archive central directory contains invalid entry signature.'
        }
        $cdCount++
        if ($cdCount -gt $MaxEntries) {
            return "Archive central directory exceeds maxEntries limit ($MaxEntries) during EOCD pre-parse."
        }
        [long]$skipLen = [long][BitConverter]::ToUInt16($hdr, 28) +
                         [long][BitConverter]::ToUInt16($hdr, 30) +
                         [long][BitConverter]::ToUInt16($hdr, 32)
        if ($skipLen -gt ($cdEnd - $Stream.Position)) {
            return 'Archive central directory entry payload extends past central directory bounds.'
        }
        $Stream.Position += $skipLen
    }

    if ($Stream.Position -ne $cdEnd) {
        return 'Archive central directory did not terminate cleanly at declared end offset.'
    }
    if ($cdCount -ne $eocdEntries) {
        return "Archive central directory entry count ($cdCount) does not match EOCD count ($eocdEntries)."
    }
    return $null
}

function Test-DfCleanRoomHandover {
    <#
    .SYNOPSIS
    Clean-room ("deploy without us") verification for a client handover ZIP archive.
    Validates ZipSlip safety, streaming decompression limits, SaaS source isolation, excluded internal/secret files, MANIFEST.sha256 parity, SBOM, UAT, runbooks, host path leaks, and pinned ECDSA signature.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ArchivePath,
        [string]$PublicKeyPath,
        [string]$ExpectedKeyFingerprint,
        [switch]$RequirePinnedKey,
        [ValidateSet('CodeTransfer', 'SaaS')][string]$DeliveryMode = 'CodeTransfer',
        [switch]$RequireSbom,
        [switch]$RequireUat,
        [switch]$RequireRunbooks,
        [ValidateRange(1, 1000000)][int]$MaxEntries = 10000,
        [ValidateRange(1, 10737418240)][long]$MaxTotalUncompressedBytes = 536870912,
        [ValidateRange(1, 1073741824)][long]$MaxEntryBytes = 104857600,
        [ValidateRange(1.0, 10000.0)][double]$MaxCompressionRatio = 100.0,
        [scriptblock]$SmokeCommand = $null
    )

    $DeliveryMode = if ($DeliveryMode -ieq 'SaaS') { 'SaaS' } else { 'CodeTransfer' }

    if ($PSBoundParameters.ContainsKey('ExpectedKeyFingerprint') -and [string]::IsNullOrWhiteSpace($ExpectedKeyFingerprint)) {
        throw 'CLEANROOM_INVALID_FINGERPRINT'
    }

    $resolvedArchive = Assert-HandoverLocalPath -Path $ArchivePath -MustExist $true
    if (-not [IO.File]::Exists($resolvedArchive) -or [IO.Path]::GetExtension($resolvedArchive) -ine '.zip') {
        throw 'HANDOVER_ARCHIVE_NOT_FOUND'
    }
    $resolvedPubKey = $null
    if (-not [string]::IsNullOrWhiteSpace($PublicKeyPath)) {
        $resolvedPubKey = Assert-HandoverLocalPath -Path $PublicKeyPath -MustExist $true
    }

    $archiveSha256 = Get-HandoverFileSha256Hex -FilePath $resolvedArchive

    $findings = [Collections.Generic.List[hashtable]]::new()
    $verifiedCount = 0
    $sigVerified = $false
    $signatureTrust = 'UNSIGNED'
    $presentGenerated = [Collections.Generic.List[string]]::new()
    $hasSbom = $false
    $hasUat = $false
    $hasRelNotes = $false
    $hasRetired = $false
    $hasReadme = $false
    $zipLimitExceeded = $false
    $sigCheckFailed = $false
    $hasCustomRatio = $PSBoundParameters.ContainsKey('MaxCompressionRatio')

    $sigSidecar = "$resolvedArchive.sig.json"
    $requiresSigCheck = (-not [string]::IsNullOrWhiteSpace($resolvedPubKey)) -or
                        (-not [string]::IsNullOrWhiteSpace($ExpectedKeyFingerprint)) -or
                        [bool]$RequirePinnedKey -or
                        [IO.File]::Exists($sigSidecar)
    if ($requiresSigCheck) {
        if (-not [IO.File]::Exists($sigSidecar)) {
            $signatureTrust = if ($RequirePinnedKey) { 'FAIL' } else { 'UNSIGNED' }
            $sigCheckFailed = $true
            Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_SIGNATURE_INVALID' -Target ([IO.Path]::GetFileName($sigSidecar)) -Message 'Detached signature sidecar (.sig.json) is missing.'
        } else {
            try {
                $sigArgs = @{
                    ArtifactPath  = $resolvedArchive
                    SignaturePath = $sigSidecar
                }
                if (-not [string]::IsNullOrWhiteSpace($resolvedPubKey)) {
                    $sigArgs['ExpectedPublicKeyPath'] = $resolvedPubKey
                }
                if (-not [string]::IsNullOrWhiteSpace($ExpectedKeyFingerprint)) {
                    $sigArgs['ExpectedKeyFingerprint'] = $ExpectedKeyFingerprint
                }
                if ($RequirePinnedKey) {
                    $sigArgs['RequirePinnedKey'] = $true
                }
                $sigCheck = Test-DfArtifactSignature @sigArgs
                $sigVerified = ($sigCheck.status -ceq 'pass')
                $signatureTrust = [string]$sigCheck.signatureTrust
            } catch {
                $sigVerified = $false
                $signatureTrust = 'FAIL'
                $sigCheckFailed = $true
                Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_SIGNATURE_INVALID' -Target ([IO.Path]::GetFileName($sigSidecar)) -Message ([string]$_.Exception.Message)
            }
        }
    }

    $deployed = $false
    $uatPassed = $false
    $cleanRoomDeploy = 'NOT_RUN'
    $uatScenarios = 'NOT_RUN'

    if (-not $sigCheckFailed) {
    $extraction = New-DfOwnedTempDirectory -Prefix 'df-cleanroom'
    $extractDir = $extraction.Payload
    $extractNorm = $extractDir + [IO.Path]::DirectorySeparatorChar
    $operationError = $null

    try {
        $extractedPayloads = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
        [long]$totalUncompressedBytes = 0
        [int]$entryCount = 0

        $zipStream = [IO.FileStream]::new($resolvedArchive, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
        try {
            $eocdErr = Test-HandoverZipEocdMaxEntries -Stream $zipStream -MaxEntries $MaxEntries
            if ($null -ne $eocdErr) {
                Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_ZIP_BOMB' -Target ([IO.Path]::GetFileName($resolvedArchive)) -Message $eocdErr
                $zipLimitExceeded = $true
            } else {
                $zipStream.Position = 0
                $zip = [IO.Compression.ZipArchive]::new($zipStream, [IO.Compression.ZipArchiveMode]::Read, $false, $script:HandoverZipUtf8)
                try {
            $copyBuf = [byte[]]::new(65536)
            $seenEntries = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
            foreach ($entry in $zip.Entries) {
                $entryCount++
                if ($entryCount -gt $MaxEntries) {
                    Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_ZIP_BOMB' -Target ([string]$entry.FullName) -Message "Archive exceeds maxEntries limit ($MaxEntries)."
                    $zipLimitExceeded = $true
                    break
                }

                $rawName = [string]$entry.FullName
                if ([string]::IsNullOrWhiteSpace($rawName)) { continue }

                $isTraversal = ($rawName -match '(^|[\\/])\.\.([\\/]|$)') -or
                               $rawName.StartsWith('/') -or
                               $rawName.StartsWith('\') -or
                               $rawName.Contains(':')
                $norm = ($rawName.Replace('\', '/')).TrimStart('/')

                if ($isTraversal) {
                    Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_ZIP_SLIP' -Target $rawName -Message 'Archive entry attempts path traversal or rooted extraction.'
                    continue
                }

                if ($rawName.EndsWith('/') -or $rawName.EndsWith('\')) { continue }

                if (-not $seenEntries.Add($norm)) {
                    Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_DUPLICATE_ENTRY' -Target $norm -Message 'Archive contains duplicate entry path.'
                    continue
                }

                $destPath = [IO.Path]::GetFullPath((Join-Path $extractDir ($norm.Replace('/', [IO.Path]::DirectorySeparatorChar))))
                if (-not $destPath.StartsWith($extractNorm, [StringComparison]::OrdinalIgnoreCase)) {
                    Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_ZIP_SLIP' -Target $rawName -Message 'Archive entry escapes clean-room root.'
                    continue
                }

                [long]$declaredUncompressed = $entry.Length
                [long]$declaredCompressed = $entry.CompressedLength
                if ($declaredUncompressed -gt $MaxEntryBytes) {
                    Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_ZIP_BOMB' -Target $norm -Message "Entry '$norm' exceeds maxEntryBytes limit ($MaxEntryBytes)."
                    $zipLimitExceeded = $true
                    break
                }
                if (($totalUncompressedBytes + $declaredUncompressed) -gt $MaxTotalUncompressedBytes) {
                    Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_ZIP_BOMB' -Target $norm -Message "Archive exceeds maxTotalUncompressedBytes limit ($MaxTotalUncompressedBytes)."
                    $zipLimitExceeded = $true
                    break
                }
                if (($declaredUncompressed -ge 4096) -or ($hasCustomRatio -and $declaredUncompressed -gt 0)) {
                    if ($declaredCompressed -le 0 -or (($declaredUncompressed / [double]$declaredCompressed) -gt $MaxCompressionRatio)) {
                        Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_ZIP_BOMB' -Target $norm -Message "Entry '$norm' exceeds maxCompressionRatio limit ($MaxCompressionRatio)."
                        $zipLimitExceeded = $true
                        break
                    }
                }

                if (-not $script:GeneratedHandoverFiles.Contains($norm)) {
                    if (Test-HandoverExcludedPath -RelPath $norm) {
                        Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_FORBIDDEN_FILE_LEAK' -Target $norm -Message 'Archive contains an excluded internal studio, VCS, key, or env file.'
                    }
                    if ($DeliveryMode -ceq 'SaaS' -and (Test-HandoverSaasSourcePath -RelPath $norm)) {
                        Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_SAAS_SOURCE_LEAK' -Target $norm -Message 'SaaS handover archive must not contain source code payload.'
                    }
                }

                $parent = Split-Path -Parent $destPath
                if (-not [string]::IsNullOrWhiteSpace($parent) -and -not [IO.Directory]::Exists($parent)) {
                    [void][IO.Directory]::CreateDirectory($parent)
                }
                $es = $entry.Open()
                $fsOut = [IO.File]::Open($destPath, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
                [long]$entryReadTotal = 0
                $abortedEntry = $false
                try {
                    while (($read = $es.Read($copyBuf, 0, $copyBuf.Length)) -gt 0) {
                        $entryReadTotal += $read
                        $totalUncompressedBytes += $read
                        if ($entryReadTotal -gt $MaxEntryBytes) {
                            Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_ZIP_BOMB' -Target $norm -Message "Entry '$norm' exceeds maxEntryBytes limit ($MaxEntryBytes)."
                            $zipLimitExceeded = $true
                            $abortedEntry = $true
                            break
                        }
                        if ($totalUncompressedBytes -gt $MaxTotalUncompressedBytes) {
                            Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_ZIP_BOMB' -Target $norm -Message "Archive exceeds maxTotalUncompressedBytes limit ($MaxTotalUncompressedBytes)."
                            $zipLimitExceeded = $true
                            $abortedEntry = $true
                            break
                        }
                        if (($entryReadTotal -ge 4096) -or ($hasCustomRatio -and $entryReadTotal -gt 0)) {
                            if ($declaredCompressed -le 0 -or (($entryReadTotal / [double]$declaredCompressed) -gt $MaxCompressionRatio)) {
                                Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_ZIP_BOMB' -Target $norm -Message "Entry '$norm' exceeds maxCompressionRatio limit ($MaxCompressionRatio)."
                                $zipLimitExceeded = $true
                                $abortedEntry = $true
                                break
                            }
                        }
                        $fsOut.Write($copyBuf, 0, $read)
                    }
                } finally {
                    $fsOut.Dispose()
                    $es.Dispose()
                }
                if ($abortedEntry) {
                    if ([IO.File]::Exists($destPath)) { Remove-Item -LiteralPath $destPath -Force -ErrorAction SilentlyContinue }
                    break
                }

                if ($script:GeneratedHandoverFiles.Contains($norm)) {
                    $presentGenerated.Add($norm)
                } else {
                    [void]$extractedPayloads.Add($norm)
                }
            }
                } finally {
                    $zip.Dispose()
                }
            }
        } finally {
            $zipStream.Dispose()
        }

        if (-not $zipLimitExceeded) {
            $dossierPath = Join-Path $extractDir 'HANDOVER-DOSSIER.md'
            $manifestPath = Join-Path $extractDir 'MANIFEST.sha256'
            if (-not [IO.File]::Exists($dossierPath)) {
                Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_MISSING_REQUIRED_FILE' -Target 'HANDOVER-DOSSIER.md' -Message 'Missing HANDOVER-DOSSIER.md in clean-room extract.'
            }
            if (-not [IO.File]::Exists($manifestPath)) {
                Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_MISSING_REQUIRED_FILE' -Target 'MANIFEST.sha256' -Message 'Missing MANIFEST.sha256 in clean-room extract.'
            } else {
                $manifestMap = @{}
                $shaRaw = [IO.File]::ReadAllText($manifestPath, $script:HandoverUtf8)
                $shaLines = @(($shaRaw -replace "`r`n", "`n").TrimEnd("`n") -split "`n" | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
                foreach ($ln in $shaLines) {
                    if ($ln -notmatch '^([0-9a-f]{64})  (.+)$') {
                        Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_MANIFEST_INVALID_LINE' -Target 'MANIFEST.sha256' -Message 'Malformed SHA-256 entry line in MANIFEST.sha256.'
                        continue
                    }
                    $expHash = $Matches[1]
                    $relPath = $Matches[2].Replace('\', '/')
                    if ($relPath -match '(^|/)\.\.(/|$)' -or $relPath.StartsWith('/') -or $relPath.Contains(':')) {
                        Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_ZIP_SLIP' -Target $relPath -Message 'Manifest lists unsafe relative path.'
                        continue
                    }
                    $manifestMap[$relPath] = $expHash
                    $candPath = [IO.Path]::GetFullPath((Join-Path $extractDir ($relPath.Replace('/', [IO.Path]::DirectorySeparatorChar))))
                    if (-not $candPath.StartsWith($extractNorm, [StringComparison]::OrdinalIgnoreCase) -or -not [IO.File]::Exists($candPath)) {
                        Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_MANIFEST_MISSING_FILE' -Target $relPath -Message 'File listed in MANIFEST.sha256 is missing from archive.'
                        continue
                    }
                    $gotHash = Get-HandoverFileSha256Hex -FilePath $candPath
                    if ($gotHash -cne $expHash) {
                        Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_SHA_MISMATCH' -Target $relPath -Message 'Extracted payload file SHA-256 differs from MANIFEST.sha256.'
                        continue
                    }
                    $verifiedCount++
                }
                foreach ($pRel in $extractedPayloads) {
                    if (-not $manifestMap.ContainsKey($pRel)) {
                        Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_UNLISTED_FILE' -Target $pRel -Message 'Archive contains payload file not covered by MANIFEST.sha256.'
                    }
                }
            }

            foreach ($pRel in $extractedPayloads) {
                $candPath = Join-Path $extractDir ($pRel.Replace('/', [IO.Path]::DirectorySeparatorChar))
                if ([IO.File]::Exists($candPath)) {
                    try {
                        Assert-HandoverFileNoSecrets -RelPath $pRel -FilePath $candPath
                    } catch {
                        Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_SECRET_LEAK' -Target $pRel -Message ([string]$_.Exception.Message)
                    }
                }
            }

            foreach ($docRel in @('HANDOVER-DOSSIER.md', 'UAT-SCRIPT.md', 'ACCEPTANCE-ACT.md', 'RELEASE-NOTES.md', 'RETIRED-CHECKLIST.md')) {
                $docFull = Join-Path $extractDir $docRel
                if ([IO.File]::Exists($docFull)) {
                    $docTxt = [IO.File]::ReadAllText($docFull, $script:HandoverUtf8)
                    if ($docTxt -match '[A-Za-z]:\\') {
                        Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_HOST_PATH_LEAK' -Target $docRel -Message 'Generated handover document leaks local host drive paths.'
                    }
                }
            }

            $sbomPath = Join-Path $extractDir 'sbom.cdx.json'
            if ([IO.File]::Exists($sbomPath)) {
                $hasSbom = $true
                try {
                    $sbomObj = [IO.File]::ReadAllText($sbomPath, $script:HandoverUtf8) | ConvertFrom-Json -AsHashtable
                    $sbomValid = ($null -ne $sbomObj) -and
                        ([string]$sbomObj['bomFormat'] -ceq 'CycloneDX') -and
                        ([string]$sbomObj['specVersion'] -cmatch '\A\d+\.\d+(?:\.\d+)?\z') -and
                        ($sbomObj.ContainsKey('version') -and ([int]$sbomObj['version'] -ge 1)) -and
                        ($sbomObj.ContainsKey('components') -and ($sbomObj['components'] -is [System.Collections.IList]))
                    if ($sbomValid) {
                        foreach ($comp in @($sbomObj['components'])) {
                            if (-not ($comp -is [System.Collections.IDictionary]) -or
                                [string]::IsNullOrWhiteSpace([string]$comp['name']) -or
                                [string]::IsNullOrWhiteSpace([string]$comp['version'])) {
                                $sbomValid = $false
                                break
                            }
                        }
                    }
                    if (-not $sbomValid) {
                        Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_INVALID_SBOM' -Target 'sbom.cdx.json' -Message 'sbom.cdx.json failed CycloneDX structural validation (bomFormat/specVersion/version/components).'
                    }
                } catch {
                    Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_INVALID_SBOM' -Target 'sbom.cdx.json' -Message 'sbom.cdx.json failed JSON validation.'
                }
            } elseif ($RequireSbom) {
                Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_MISSING_SBOM' -Target 'sbom.cdx.json' -Message 'CycloneDX SBOM required by clean-room policy is missing.'
            }

            $uatExists = [IO.File]::Exists((Join-Path $extractDir 'UAT-SCRIPT.md'))
            $actExists = [IO.File]::Exists((Join-Path $extractDir 'ACCEPTANCE-ACT.md'))
            $hasUat = ($uatExists -and $actExists)
            if ($RequireUat -and -not $hasUat) {
                Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_MISSING_UAT' -Target 'UAT-SCRIPT.md' -Message 'Both UAT-SCRIPT.md and ACCEPTANCE-ACT.md are required by policy.'
            }

            $hasRelNotes = [IO.File]::Exists((Join-Path $extractDir 'RELEASE-NOTES.md'))
            $hasRetired = [IO.File]::Exists((Join-Path $extractDir 'RETIRED-CHECKLIST.md'))
            $hasReadme = [IO.File]::Exists((Join-Path $extractDir 'README.md'))
            if (-not $hasReadme) {
                Add-CleanRoomFinding -Findings $findings -Severity 'WARN' -Code 'CLEANROOM_README_MISSING' -Target 'README.md' -Message 'README.md not found in client handover archive.'
            }

            if ($RequireRunbooks -and -not [IO.File]::Exists((Join-Path $extractDir 'runbooks/deploy.md'))) {
                Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_MISSING_RUNBOOK' -Target 'runbooks/deploy.md' -Message 'Operational deploy runbook is required by clean-room policy.'
            }

            if ($null -ne $SmokeCommand -and @($findings | Where-Object { $_['severity'] -ceq 'ERROR' }).Count -eq 0) {
                $smokeExitOk = $false
                Push-Location -LiteralPath $extractDir
                try {
                    $global:LASTEXITCODE = 0
                    $null = & $SmokeCommand $extractDir
                    if ($LASTEXITCODE -eq 0 -or $null -eq $LASTEXITCODE) {
                        $smokeExitOk = $true
                    }
                } catch {
                    $smokeExitOk = $false
                    Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_SMOKE_FAILED' -Target ([IO.Path]::GetFileName($resolvedArchive)) -Message ("Clean-room smoke execution failed: " + $_.Exception.Message)
                } finally {
                    Pop-Location
                }
                if ($smokeExitOk) {
                    $deployed = $true
                    $cleanRoomDeploy = 'PASS'
                } else {
                    $deployed = $false
                    $cleanRoomDeploy = 'FAIL'
                    if (@($findings | Where-Object { $_['code'] -ceq 'CLEANROOM_SMOKE_FAILED' }).Count -eq 0) {
                        Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_SMOKE_FAILED' -Target ([IO.Path]::GetFileName($resolvedArchive)) -Message 'Clean-room smoke execution exited with non-zero status.'
                    }
                }
            }
        }
    } catch {
        $operationError = $_
        throw
    } finally {
        Remove-DfOwnedTempDirectory -Directory $extraction -PrimaryError $operationError
    }
    }

    $errorCount = @($findings | Where-Object { $_['severity'] -ceq 'ERROR' }).Count
    $warningCount = @($findings | Where-Object { $_['severity'] -ceq 'WARN' }).Count
    $status = if ($errorCount -eq 0) { 'pass' } else { 'fail' }
    $integrityErrors = @($findings | Where-Object { $_['severity'] -ceq 'ERROR' -and $_['code'] -cne 'CLEANROOM_SIGNATURE_INVALID' -and $_['code'] -cne 'CLEANROOM_SMOKE_FAILED' }).Count
    $archiveIntact = (-not $sigCheckFailed) -and (-not $zipLimitExceeded) -and ($integrityErrors -eq 0)
    $archiveIntegrity = if ($sigCheckFailed) { 'NOT_RUN' } elseif ($archiveIntact) { 'VERIFIED' } else { 'FAIL' }

    $verificationStates = [ordered]@{
        archiveIntact     = $archiveIntact
        signatureVerified = $sigVerified
        deployed          = $deployed
        uatPassed         = $uatPassed
        archiveIntegrity  = $archiveIntegrity
        signatureTrust    = $signatureTrust
        cleanRoomDeploy   = $cleanRoomDeploy
        uatScenarios      = $uatScenarios
    }

    return [pscustomobject][ordered]@{
        status              = $status
        archiveFile         = [IO.Path]::GetFileName($resolvedArchive)
        archiveSha256       = $archiveSha256
        deliveryMode        = $DeliveryMode
        verifiedFiles       = $verifiedCount
        generatedFiles      = @($presentGenerated | Sort-Object -Unique)
        archiveIntact       = $archiveIntact
        signatureVerified   = $sigVerified
        deployed            = $deployed
        uatPassed           = $uatPassed
        archiveIntegrity    = $archiveIntegrity
        signatureTrust      = $signatureTrust
        cleanRoomDeploy     = $cleanRoomDeploy
        uatScenarios        = $uatScenarios
        verificationStates  = $verificationStates
        hasSbom             = $hasSbom
        hasUat              = $hasUat
        hasReleaseNotes     = $hasRelNotes
        hasRetiredChecklist = $hasRetired
        hasReadme           = $hasReadme
        errorCount          = $errorCount
        warningCount        = $warningCount
        findings            = @($findings)
    }
}

function New-RetiredChecklistMarkdown {
    param([Parameter(Mandatory)][string]$ProjectName)

    $lines = @(
        "# Decommissioning (RETIRED) Checklist: $ProjectName",
        '',
        '- **Lifecycle Target State:** `RETIRED` (requires valid `END-OF-LIFE-NOTICE` and zero unarchived dependencies).',
        '',
        '1. **Data Export & Verification:** Export final customer datasets in portable JSON/CSV/SQL format and verify SHA-256 checksums.',
        '2. **Cold Archive Retention:** Store signed release bundle + `sbom.cdx.json` + `ACCEPTANCE-ACT.md` per retention policy.',
        '3. **Credential & Integration Revocation:** Revoke all API keys, OAuth clients, webhooks, TLS certificates, and service accounts.',
        '4. **Infrastructure & DNS Teardown:** Drain queues, disable DNS records, destroy ephemeral compute/storage volumes, confirm zero billing drift.',
        '5. **Audit & Closure:** Record final decommissioning ticket and mark `plan/lifecycle-state.json` state as `RETIRED`.'
    )
    return (($lines -join "`n") + "`n")
}

function New-HandoverDossierMarkdown {
    param(
        [Parameter(Mandatory)][string]$ProjectName,
        [string]$ProjectId,
        [string]$ClientName,
        [string]$Tier,
        [string]$NdaLevel,
        [ValidateSet('CodeTransfer', 'SaaS')][string]$DeliveryMode = 'CodeTransfer',
        [AllowEmptyCollection()][string[]]$Profiles = @(),
        [bool]$HasMise,
        [int]$FileCount,
        [long]$TotalBytes,
        [bool]$IncludeUat = $false,
        [bool]$IncludeReleaseNotes = $false,
        [bool]$IncludeRetiredChecklist = $false,
        [string]$CommitSha,
        [string]$SourceMode = 'filesystem',
        [string]$SourceNotice = ''
    )

    $DeliveryMode = if ($DeliveryMode -ieq 'SaaS') { 'SaaS' } else { 'CodeTransfer' }
    $bt = '`'
    $profArr = @($Profiles | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
    $profLabel = if ($profArr.Count -gt 0) { ($profArr | ForEach-Object { $bt + $_ + $bt }) -join ', ' } else { 'none' }
    $idLabel = if (-not [string]::IsNullOrWhiteSpace($ProjectId)) { $bt + $ProjectId + $bt } else { 'n/a' }
    $clientLabel = if (-not [string]::IsNullOrWhiteSpace($ClientName)) { $ClientName } else { 'n/a' }
    $tierLabel = if (-not [string]::IsNullOrWhiteSpace($Tier)) { $bt + $Tier + $bt } else { 'n/a' }
    $ndaLabel = if (-not [string]::IsNullOrWhiteSpace($NdaLevel)) { $bt + $NdaLevel + $bt } else { 'n/a' }
    $commitLabel = if (-not [string]::IsNullOrWhiteSpace($CommitSha)) { $bt + $CommitSha + $bt } else { 'non-git' }

    $lines = [Collections.Generic.List[string]]::new()
    $lines.Add("# Client Handover Dossier: $ProjectName")
    $lines.Add('')
    $lines.Add("- **Project ID:** $idLabel")
    $lines.Add("- **Client:** $clientLabel")
    $lines.Add("- **Quality Tier:** $tierLabel")
    $lines.Add("- **NDA Class:** $ndaLabel")
    $lines.Add("- **Delivery Mode:** $($bt)$DeliveryMode$($bt)")
    $lines.Add("- **Source Mode / Commit SHA:** $($bt)$SourceMode$($bt) / $commitLabel")
    if ($SourceNotice) { $lines.Add("- **Source note:** $SourceNotice") }
    $lines.Add("- **Stack Profiles:** $profLabel")
    $lines.Add("- **Exported Files:** $FileCount ($TotalBytes bytes)")
    $lines.Add("- **mise.toml Present:** $HasMise")
    $lines.Add("- **Included Artifacts:** $($bt)UAT=$($IncludeUat)$($bt), $($bt)ReleaseNotes=$($IncludeReleaseNotes)$($bt), $($bt)RetiredChecklist=$($IncludeRetiredChecklist)$($bt)")
    $lines.Add('')
    $lines.Add('## Architecture & Verification')
    $lines.Add('')
    $lines.Add('- Verify integrity of every delivered artifact against ' + $bt + 'MANIFEST.sha256' + $bt + '.')
    $lines.Add('- Internal studio automation, agent prompt shims, and local secret/index files were stripped prior to packaging.')
    $lines.Add('')
    $lines.Add('## Runbook')
    $lines.Add('')
    $lines.Add('- Unpack ' + $bt + "$ProjectName-handover.zip" + $bt + ' into a clean directory.')
    $lines.Add('- Review ' + $bt + 'mise.toml' + $bt + ' and CI workflow under ' + $bt + '.github/workflows/' + $bt + ' before running project builds.')
    $lines.Add('')
    $lines.Add('## 5-Block Handover & Gate G6 Go/No-Go Checklist')
    $lines.Add('')
    $lines.Add('1. **Code & Supply Chain (Block 1):** Clean source snapshot, ' + $bt + 'MANIFEST.sha256' + $bt + ' parity, and CycloneDX ' + $bt + 'sbom.cdx.json' + $bt + ' verified.')
    $lines.Add('2. **Access Transfer & Secret Rotation (Block 2):** Rotate deployment keys, CI secrets, and webhook tokens; verify zero studio secrets shipped.')
    $lines.Add('3. **Documentation, Runbooks & Known Issues (Block 3):** Review ' + $bt + 'README.md' + $bt + ', ' + $bt + 'runbooks/' + $bt + ', ' + $bt + 'RELEASE-NOTES.md' + $bt + ', and open P2/P3 items.')
    $lines.Add('4. **Training & Warranty SLA (Block 4):** Walkthrough of architecture/ops runbooks completed and warranty support channel confirmed.')
    $lines.Add('5. **Legal Sign-Off & Acceptance Act (Block 5):** Execute ' + $bt + 'UAT-SCRIPT.md' + $bt + ' and sign ' + $bt + 'ACCEPTANCE-ACT.md' + $bt + ' (zero P0/P1 blockers).')
    $lines.Add('')
    $lines.Add('## Delivery Mode Matrix (CodeTransfer vs SaaS)')
    $lines.Add('')
    $lines.Add('| Aspect | CodeTransfer | SaaS |')
    $lines.Add('| --- | --- | --- |')
    $lines.Add('| Ownership | Customer owns repository, CI/CD, and runtime infra | Studio operates managed runtime; tenant owns exported data/APIs |')
    $lines.Add('| Primary Package | Source ZIP + SBOM + CI + Runbooks | Tenant runbook + API contract + Release Notes + SLA + Data Export |')
    $lines.Add('| Post-G6 Access | Revoke temporary vendor credentials after cutover | Retain monitored least-privilege SRE access under SLA |')
    $lines.Add('')
    $lines.Add('## AI-Artifacts Handover Policy')
    $lines.Add('')
    $lines.Add('- **Stripped on Export:** Internal agent instructions (' + $bt + 'AGENTS.md' + $bt + ', ' + $bt + 'CLAUDE.md' + $bt + ', ' + $bt + 'GEMINI.md' + $bt + ', ' + $bt + '.cursor/' + $bt + '), studio viewer tooling, and KB inbox drafts.')
    $lines.Add('- **Preserved for Client:** Architecture Decision Records (' + $bt + 'docs/adr/' + $bt + '), API/event schemas (' + $bt + 'contracts/' + $bt + '), formal specs (' + $bt + 'spec/' + $bt + '), and test suites (' + $bt + 'tests/' + $bt + ').')
    $lines.Add('')
    $lines.Add('## Gate Separation (G7 != G9 != G10)')
    $lines.Add('')
    $lines.Add('- **G7 (Merge):** Code integration onto target branch only; never grants release or customer sign-off.')
    $lines.Add('- **G9 (Release Authorization):** Internal Go/No-Go sign-off verifying tests, Oracle, SARIF/SBOM, and exact commit SHA.')
    $lines.Add('- **G10 (Customer Acceptance Act):** Client acceptance bound to exact ' + $bt + 'archiveSha256' + $bt + ' digest of the delivered package.')
    $lines.Add('- **Four-Way Acceptance Split:** ' + $bt + 'TASK_ACCEPTED != MERGED != DELIVERED != CUSTOMER_ACCEPTED' + $bt + '; timer-based auto-acceptance is forbidden.')
    $lines.Add('')
    $lines.Add('## Honest Limitations & Residual Risks (Честные ограничения и остаточные риски)')
    $lines.Add('')
    $lines.Add('- **Runtime Assumptions:** Requires verified clean-room target execution against the exact artifact SHA-256 reported by ' + $bt + 'smoke-verify' + $bt + '.')
    $lines.Add('- **Residual Risks:** Client operational secrets, target cloud IAM policies, and post-cutover drift outside ' + $bt + 'MANIFEST.sha256' + $bt + ' remain customer-governed.')

    if ($IncludeRetiredChecklist) {
        $lines.Add('')
        $lines.Add('## Decommissioning (RETIRED) Checklist')
        $lines.Add('')
        $lines.Add('- Refer to ' + $bt + 'RETIRED-CHECKLIST.md' + $bt + ' for end-of-life data export, cold archive checksums, credential revocation, and DNS teardown.')
    }

    return (($lines -join "`n") + "`n")
}

function Invoke-HandoverStreamInspectAndCopy {
    param(
        [Parameter(Mandatory)][string]$RelPath,
        [Parameter(Mandatory)][IO.Stream]$SourceStream,
        [long]$ExpectedBytes,
        [long]$MaxFileBytes,
        [AllowNull()][IO.Stream]$DestStream
    )

    $inc = [Security.Cryptography.IncrementalHash]::CreateHash([Security.Cryptography.HashAlgorithmName]::SHA256)
    try {
        if ($ExpectedBytes -eq 0) {
            $shaHex = [Convert]::ToHexString($inc.GetHashAndReset()).ToLowerInvariant()
            return [pscustomobject]@{ sha256 = $shaHex; bytes = [long]0 }
        }
        $chunkSize = 262144
        $overlap = 512
        $buf = [byte[]]::new($chunkSize + $overlap)
        $carryLen = 0
        [long]$remaining = $ExpectedBytes
        [long]$totalRead = 0
        $isFirst = $true
        $encKind = $null

        while ($remaining -gt 0) {
            $toRead = [int][Math]::Min($chunkSize, $remaining)
            $read = 0
            while ($read -lt $toRead) {
                $r = $SourceStream.Read($buf, $carryLen + $read, $toRead - $read)
                if ($r -le 0) { break }
                $read += $r
            }
            if ($read -le 0) { break }
            $totalRead += $read
            $remaining -= $read
            if ($totalRead -gt $MaxFileBytes) {
                throw "HANDOVER_FILE_TOO_LARGE:$RelPath"
            }

            $inc.AppendData($buf, $carryLen, $read)
            if ($null -ne $DestStream) {
                $DestStream.Write($buf, $carryLen, $read)
            }

            $totalChunk = $carryLen + $read
            if ($isFirst) {
                $sampleLen = [Math]::Min($totalChunk, 256)
                $sample = [byte[]]::new($sampleLen)
                [Array]::Copy($buf, 0, $sample, 0, $sampleLen)
                $encKind = Get-HandoverTextEncodingKind -SampleBytes $sample
            }
            if ($encKind -cne 'binary' -and $encKind -cne 'empty') {
                $txt = Decode-HandoverSecretChunk -EncodingKind $encKind -ChunkBytes $buf -Count $totalChunk -IsFirstChunk $isFirst
                Assert-HandoverTextNoSecrets -RelPath $RelPath -Text $txt
            }
            $isFirst = $false
            if ($remaining -gt 0) {
                $nextCarry = [Math]::Min($overlap, $totalChunk)
                if ($encKind -and $encKind.StartsWith('utf16')) { $nextCarry = $nextCarry - ($nextCarry % 2) }
                [Array]::Copy($buf, $totalChunk - $nextCarry, $buf, 0, $nextCarry)
                $carryLen = $nextCarry
            }
        }

        if ($totalRead -ne $ExpectedBytes) {
            throw "HANDOVER_STREAM_TRUNCATED:$RelPath"
        }
        $shaHex = [Convert]::ToHexString($inc.GetHashAndReset()).ToLowerInvariant()
        return [pscustomobject]@{ sha256 = $shaHex; bytes = $totalRead }
    } finally {
        $inc.Dispose()
    }
}

function Get-HandoverPrunedFilesystemCandidates {
    param(
        [Parameter(Mandatory)][string]$SourceRoot,
        [Parameter(Mandatory)][string]$DeliveryMode,
        [bool]$IncludeSourceInSaaS,
        [long]$MaxFileBytes,
        [AllowNull()]$AllowlistSet
    )

    $candidates = [Collections.Generic.List[hashtable]]::new()
    $excludedCount = 0
    $stack = [Collections.Generic.Stack[string]]::new()
    $stack.Push($SourceRoot)

    while ($stack.Count -gt 0) {
        $dirPath = $stack.Pop()
        $dirInfo = [IO.DirectoryInfo]::new($dirPath)
        foreach ($sub in $dirInfo.EnumerateDirectories()) {
            if (($sub.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
                $excludedCount++
                continue
            }
            if ($script:ExcludedDirSegments.Contains($sub.Name)) {
                $excludedCount++
                continue
            }
            $relDir = [IO.Path]::GetRelativePath($SourceRoot, $sub.FullName).Replace('\', '/')
            if ($relDir.Equals('data/knowledge/inbox', [StringComparison]::OrdinalIgnoreCase)) {
                $excludedCount++
                continue
            }
            if ($DeliveryMode -ceq 'SaaS' -and -not $IncludeSourceInSaaS -and $script:SaasExcludedDirSegments.Contains($sub.Name)) {
                $excludedCount++
                continue
            }
            $stack.Push($sub.FullName)
        }

        foreach ($f in $dirInfo.EnumerateFiles()) {
            if (($f.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
                $excludedCount++
                continue
            }
            $rel = [IO.Path]::GetRelativePath($SourceRoot, $f.FullName).Replace('\', '/')
            if (Test-HandoverExcludedPath -RelPath $rel) {
                $excludedCount++
                continue
            }
            if ($DeliveryMode -ceq 'SaaS' -and -not $IncludeSourceInSaaS -and (Test-HandoverSaasSourcePath -RelPath $rel)) {
                $excludedCount++
                continue
            }
            if ($null -ne $AllowlistSet -and -not $AllowlistSet.Contains($rel)) {
                continue
            }
            if ($f.Length -gt $MaxFileBytes) {
                throw "HANDOVER_FILE_TOO_LARGE:$rel"
            }
            $candidates.Add([ordered]@{
                rel      = $rel
                fullPath = $f.FullName
                oid      = $null
                bytes    = $f.Length
            })
        }
    }

    return [pscustomobject]@{
        candidates    = $candidates
        excludedCount = $excludedCount
    }
}

function Test-HandoverSnapshotMetaPath {
    param([Parameter(Mandatory)][string]$RelPath)

    $norm = $RelPath.Replace('\', '/')
    if ($norm -in @(
        '.etalon.json', 'mise.toml', 'client/SOW.md', 'SPEC.md',
        'package.json', '.npmrc', 'pnpm-lock.yaml', 'package-lock.json', 'yarn.lock', 'bun.lock', 'bun.lockb',
        'pyproject.toml', 'uv.lock', 'poetry.lock', 'requirements.txt', 'src/app.py', 'src/pipeline.py',
        'go.mod', 'go.sum', 'pubspec.yaml', 'pubspec.lock',
        'Dockerfile', 'compose.dev.yaml', 'compose.data.yaml', 'compose.yaml', 'compose.yml', 'docker-compose.yaml', 'docker-compose.yml',
        'Cargo.toml', 'Cargo.lock', 'Directory.Packages.props', 'packages.lock.json'
    )) { return $true }
    if ($norm.StartsWith('spec/', [StringComparison]::OrdinalIgnoreCase)) { return $true }
    if ($norm -match '^([^/]+/){0,3}[^/]+\.csproj$' -and $norm -notmatch '(^|/)(?:bin|obj|\.git|node_modules|\.worktrees)/') { return $true }
    return $false
}

function Get-HandoverGitTreeCandidates {
    param(
        [Parameter(Mandatory)][string]$SourceRoot,
        [Parameter(Mandatory)][string]$CommitSha,
        [Parameter(Mandatory)][string]$DeliveryMode,
        [bool]$IncludeSourceInSaaS,
        [long]$MaxFileBytes,
        [AllowNull()]$AllowlistSet
    )

    $candidates = [Collections.Generic.List[hashtable]]::new()
    $snapshotItems = [Collections.Generic.List[hashtable]]::new()
    $excludedCount = 0

    $lsRes = Invoke-HandoverCleanGit -WorkingDirectory $SourceRoot -Arguments @('ls-tree', '-r', '-l', '-z', $CommitSha)
    if ($lsRes.ExitCode -ne 0) {
        throw 'HANDOVER_GIT_LIST_FAILED'
    }
    $records = $lsRes.StdOut.Split([char]0)
    foreach ($rec in $records) {
        if ([string]::IsNullOrEmpty($rec)) { continue }
        $tabIdx = $rec.IndexOf("`t")
        if ($tabIdx -lt 0) { continue }
        $meta = $rec.Substring(0, $tabIdx)
        $rel = $rec.Substring($tabIdx + 1).Replace('\', '/')
        $parts = $meta -split '\s+'
        if ($parts.Length -lt 4) { continue }
        $mode = $parts[0]
        $objType = $parts[1]
        $oid = $parts[2]
        $sizeStr = $parts[3]
        if ($objType -cne 'blob' -or $mode -ceq '120000') {
            $excludedCount++
            continue
        }
        [long]$blobBytes = 0
        if (-not [long]::TryParse($sizeStr, [ref]$blobBytes)) {
            throw "HANDOVER_GIT_OBJECT_INVALID:$rel"
        }

        if ($blobBytes -le 10485760 -and (Test-HandoverSnapshotMetaPath -RelPath $rel)) {
            $snapshotItems.Add([ordered]@{ rel = $rel; oid = $oid; bytes = $blobBytes })
        }

        if (Test-HandoverExcludedPath -RelPath $rel) {
            $excludedCount++
            continue
        }
        if ($DeliveryMode -ceq 'SaaS' -and -not $IncludeSourceInSaaS -and (Test-HandoverSaasSourcePath -RelPath $rel)) {
            $excludedCount++
            continue
        }
        if ($null -ne $AllowlistSet -and -not $AllowlistSet.Contains($rel)) {
            continue
        }
        if ($blobBytes -gt $MaxFileBytes) {
            throw "HANDOVER_FILE_TOO_LARGE:$rel"
        }
        $candidates.Add([ordered]@{
            rel      = $rel
            fullPath = $null
            oid      = $oid
            bytes    = $blobBytes
        })
    }

    return [pscustomobject]@{
        candidates    = $candidates
        snapshotItems = $snapshotItems
        excludedCount = $excludedCount
    }
}

function Export-HandoverGitSnapshotMetadata {
    param(
        [Parameter(Mandatory)][string]$WorkingDirectory,
        [Parameter(Mandatory)][AllowEmptyCollection()][object[]]$SnapshotItems,
        [Parameter(Mandatory)][string]$SnapshotDir
    )

    [void][IO.Directory]::CreateDirectory($SnapshotDir)
    if ($null -eq $SnapshotItems -or $SnapshotItems.Count -eq 0) { return }

    $batch = Start-HandoverGitBatchReader -WorkingDirectory $WorkingDirectory
    try {
        $buf = [byte[]]::new(65536)
        foreach ($item in $SnapshotItems) {
            $rel = [string]$item['rel']
            $oid = [string]$item['oid']
            $req = [Text.Encoding]::ASCII.GetBytes("$oid`n")
            $batch.inS.Write($req, 0, $req.Length)
            $batch.inS.Flush()

            $lb = [Collections.Generic.List[byte]]::new()
            while (($b = $batch.outS.ReadByte()) -ge 0) {
                if ($b -eq 10) { break }
                $lb.Add([byte]$b)
            }
            $hdr = $script:HandoverUtf8.GetString($lb.ToArray())
            $hdrParts = $hdr -split ' '
            if ($hdrParts.Length -lt 3 -or $hdrParts[1] -cne 'blob') {
                throw "HANDOVER_GIT_OBJECT_INVALID:$rel"
            }
            [long]$sz = 0
            if (-not [long]::TryParse($hdrParts[2], [ref]$sz)) {
                throw "HANDOVER_GIT_OBJECT_INVALID:$rel"
            }

            $destPath = Join-Path $SnapshotDir ($rel.Replace('/', [IO.Path]::DirectorySeparatorChar))
            $destParent = Split-Path -Parent $destPath
            if (-not [string]::IsNullOrWhiteSpace($destParent) -and -not [IO.Directory]::Exists($destParent)) {
                [void][IO.Directory]::CreateDirectory($destParent)
            }
            $outFs = [IO.File]::Create($destPath)
            try {
                [long]$rem = $sz
                while ($rem -gt 0) {
                    $toRead = [int][Math]::Min($buf.Length, $rem)
                    $r = $batch.outS.Read($buf, 0, $toRead)
                    if ($r -le 0) { throw "HANDOVER_STREAM_TRUNCATED:$rel" }
                    $outFs.Write($buf, 0, $r)
                    $rem -= $r
                }
            } finally {
                $outFs.Dispose()
            }
            $null = $batch.outS.ReadByte()
        }
    } finally {
        try { $batch.inS.Close() } catch {}
        if (-not $batch.proc.WaitForExit(10000)) { try { $batch.proc.Kill($true) } catch {} }
        $batch.proc.Dispose()
    }
}

function Start-HandoverGitBatchReader {
    param([Parameter(Mandatory)][string]$WorkingDirectory)

    $gitCmd = Get-Command git -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($null -eq $gitCmd) { throw 'HANDOVER_GIT_NOT_FOUND' }
    $psi = [Diagnostics.ProcessStartInfo]::new($gitCmd.Source)
    $psi.UseShellExecute = $false
    $psi.RedirectStandardInput = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    foreach ($k in @($psi.Environment.Keys)) {
        if ($k.StartsWith('GIT_', [StringComparison]::OrdinalIgnoreCase)) { $null = $psi.Environment.Remove($k) }
    }
    $psi.Environment['GCM_INTERACTIVE'] = 'never'
    $psi.Environment['LC_ALL'] = 'C'
    foreach ($a in @('--no-pager', '--no-optional-locks', '--no-replace-objects', '-C', $WorkingDirectory, 'cat-file', '--batch')) {
        $psi.ArgumentList.Add($a)
    }
    $proc = [Diagnostics.Process]::Start($psi)
    $errTask = $proc.StandardError.ReadToEndAsync()
    return [pscustomobject]@{
        proc    = $proc
        inS     = $proc.StandardInput.BaseStream
        outS    = $proc.StandardOutput.BaseStream
        errTask = $errTask
    }
}

function Read-HandoverGitBatchBlob {
    param(
        [Parameter(Mandatory)]$BatchReader,
        [Parameter(Mandatory)][string]$Oid,
        [Parameter(Mandatory)][string]$RelPath,
        [long]$MaxFileBytes,
        [AllowNull()][IO.Stream]$DestStream
    )

    $req = [Text.Encoding]::ASCII.GetBytes("$Oid`n")
    $BatchReader.inS.Write($req, 0, $req.Length)
    $BatchReader.inS.Flush()

    $lb = [Collections.Generic.List[byte]]::new()
    while (($b = $BatchReader.outS.ReadByte()) -ge 0) {
        if ($b -eq 10) { break }
        $lb.Add([byte]$b)
    }
    $hdr = $script:HandoverUtf8.GetString($lb.ToArray())
    $hdrParts = $hdr -split ' '
    if ($hdrParts.Length -lt 3 -or $hdrParts[1] -cne 'blob') {
        throw "HANDOVER_GIT_OBJECT_INVALID:$RelPath"
    }
    [long]$blobSz = 0
    if (-not [long]::TryParse($hdrParts[2], [ref]$blobSz)) {
        throw "HANDOVER_GIT_OBJECT_INVALID:$RelPath"
    }
    if ($blobSz -gt $MaxFileBytes) {
        throw "HANDOVER_FILE_TOO_LARGE:$RelPath"
    }

    $res = Invoke-HandoverStreamInspectAndCopy `
        -RelPath $RelPath `
        -SourceStream $BatchReader.outS `
        -ExpectedBytes $blobSz `
        -MaxFileBytes $MaxFileBytes `
        -DestStream $DestStream
    $trail = $BatchReader.outS.ReadByte()
    if ($trail -ne 10 -and $trail -ne -1) {
        throw "HANDOVER_GIT_STREAM_DESYNC:$RelPath"
    }
    return $res
}

function Export-DfHandoverPack {
    <#
    .SYNOPSIS
    Exports a clean-room client handover ZIP archive via staging, enforcing Git tracked-tree isolation, SaaS/CodeTransfer contracts, streaming SHA-256, and optional CleanRoomVerify.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ProjectRoot,
        [Parameter(Mandatory)][string]$OutDir,
        [ValidateRange(1, 1073741824)][int]$MaxFileBytes = 10485760,
        [string]$SigningKeyPath,
        [string]$Signer = 'operator',
        [ValidateSet('CodeTransfer', 'SaaS')][string]$DeliveryMode = 'CodeTransfer',
        [string]$CommitSha,
        [switch]$TrackedOnly,
        [switch]$AllowUntracked,
        [AllowEmptyCollection()][string[]]$Allowlist = @(),
        [switch]$IncludeSourceInSaaS,
        [switch]$IncludeUat,
        [switch]$IncludeReleaseNotes,
        [switch]$IncludeRetiredChecklist,
        [switch]$CleanRoomVerify,
        [switch]$ClientContour,
        [switch]$SkipSbom,
        [switch]$DryRun
    )

    $DeliveryMode = if ($DeliveryMode -ieq 'SaaS') { 'SaaS' } else { 'CodeTransfer' }

    if ($AllowUntracked -and ($TrackedOnly -or -not [string]::IsNullOrWhiteSpace($CommitSha))) {
        throw 'HANDOVER_CONFLICTING_FLAGS'
    }

    $srcRoot = Assert-HandoverLocalPath -Path $ProjectRoot -MustExist $true
    if (-not [IO.Directory]::Exists($srcRoot)) { throw 'HANDOVER_SOURCE_NOT_DIR' }

    $destDir = Assert-HandoverLocalPath -Path $OutDir -MustExist $false
    $srcNorm = $srcRoot.TrimEnd([IO.Path]::DirectorySeparatorChar) + [IO.Path]::DirectorySeparatorChar
    $destNorm = $destDir.TrimEnd([IO.Path]::DirectorySeparatorChar) + [IO.Path]::DirectorySeparatorChar
    if ($destNorm.StartsWith($srcNorm, [StringComparison]::OrdinalIgnoreCase)) {
        throw 'HANDOVER_OUTDIR_INSIDE_SOURCE'
    }

    if (-not $DryRun -and [IO.Directory]::Exists($destDir)) {
        $existing = @(Get-ChildItem -LiteralPath $destDir -Force | Select-Object -First 1)
        if ($existing.Count -gt 0) {
            throw 'HANDOVER_OUTDIR_NOT_EMPTY'
        }
    }

    if (-not [string]::IsNullOrWhiteSpace($SigningKeyPath)) {
        $null = Assert-HandoverLocalPath -Path $SigningKeyPath -MustExist $true
    }

    $allowSet = $null
    $allowNormalized = [Collections.Generic.List[string]]::new()
    if ($null -ne $Allowlist -and @($Allowlist).Count -gt 0) {
        $allowSet = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
        foreach ($rawAllow in @($Allowlist)) {
            $normAllow = ([string]$rawAllow).Replace('\', '/').Trim()
            while ($normAllow.StartsWith('./')) { $normAllow = $normAllow.Substring(2) }
            $normAllow = $normAllow.TrimStart('/')
            if ([string]::IsNullOrWhiteSpace($normAllow) -or
                $normAllow -match '(^|/)\.\.(/|$)' -or
                $normAllow -match '^[A-Za-z]:') {
                throw 'HANDOVER_INVALID_ALLOWLIST_PATH'
            }
            if ($allowSet.Add($normAllow)) {
                $allowNormalized.Add($normAllow)
            }
        }
    }

    $hasGitMarker = Test-HandoverGitAncestor -Path $srcRoot
    $inGitRepo = $false
    $resolvedCommitSha = $null
    if ($hasGitMarker) {
        $gitProbe = Invoke-HandoverCleanGit -WorkingDirectory $srcRoot -Arguments @('rev-parse', '--is-inside-work-tree')
        if ($gitProbe.ExitCode -ne 0 -or $gitProbe.StdOut.Trim() -cne 'true') {
            if (-not $AllowUntracked) {
                throw 'HANDOVER_GIT_SNAPSHOT_FAILED'
            }
        } else {
            $inGitRepo = $true
            if (-not [string]::IsNullOrWhiteSpace($CommitSha)) {
                $rev = Invoke-HandoverCleanGit -WorkingDirectory $srcRoot -Arguments @('rev-parse', '--verify', "$CommitSha^{commit}")
                if ($rev.ExitCode -ne 0) { throw 'HANDOVER_INVALID_COMMIT_SHA' }
                $resolvedCommitSha = $rev.StdOut.Trim().ToLowerInvariant()
            } elseif (-not $AllowUntracked) {
                $revHead = Invoke-HandoverCleanGit -WorkingDirectory $srcRoot -Arguments @('rev-parse', '--verify', 'HEAD^{commit}')
                if ($revHead.ExitCode -eq 0) {
                    $resolvedCommitSha = $revHead.StdOut.Trim().ToLowerInvariant()
                } else {
                    throw 'HANDOVER_GIT_COMMIT_REQUIRED'
                }
            }
        }
    } else {
        if ($TrackedOnly -or -not [string]::IsNullOrWhiteSpace($CommitSha)) {
            throw 'HANDOVER_GIT_REPO_REQUIRED'
        }
    }

    $useGitTree = $inGitRepo -and (-not $AllowUntracked)
    $sourceMode = if ($useGitTree) { 'git-tree' } elseif ($null -ne $allowSet) { 'allowlist' } else { 'filesystem' }
    $sourceNotice = if ($sourceMode -ceq 'filesystem' -and $null -eq $resolvedCommitSha) {
        'File snapshot only: no verified Git commit. Not a release.'
    } else { $null }

    $inv = if ($useGitTree) {
        Get-HandoverGitTreeCandidates `
            -SourceRoot $srcRoot `
            -CommitSha $resolvedCommitSha `
            -DeliveryMode $DeliveryMode `
            -IncludeSourceInSaaS ([bool]$IncludeSourceInSaaS) `
            -MaxFileBytes $MaxFileBytes `
            -AllowlistSet $allowSet
    } else {
        Get-HandoverPrunedFilesystemCandidates `
            -SourceRoot $srcRoot `
            -DeliveryMode $DeliveryMode `
            -IncludeSourceInSaaS ([bool]$IncludeSourceInSaaS) `
            -MaxFileBytes $MaxFileBytes `
            -AllowlistSet $allowSet
    }

    $excludedCount = $inv.excludedCount
    $sortedCandidates = @($inv.candidates | Sort-Object -Property { $_['rel'] })

    if ($null -ne $allowSet) {
        $foundSet = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
        foreach ($c in $sortedCandidates) { [void]$foundSet.Add([string]$c['rel']) }
        foreach ($reqAllow in $allowNormalized) {
            if (-not $foundSet.Contains($reqAllow)) {
                throw "HANDOVER_ALLOWLIST_MISSING:$reqAllow"
            }
        }
    }

    $snapshot = $null
    $metaRoot = $srcRoot
    $operationError = $null
    try {
        if ($useGitTree) {
            $snapshot = New-DfOwnedTempDirectory -Prefix 'df-handover-snap'
            Export-HandoverGitSnapshotMetadata -WorkingDirectory $srcRoot -SnapshotItems $inv.snapshotItems -SnapshotDir $snapshot.Payload
            $metaRoot = $snapshot.Payload
        }

        $etalonData = $null
        $etalonPath = Join-Path $metaRoot '.etalon.json'
        if ([IO.File]::Exists($etalonPath)) {
            try {
                $etalonData = [IO.File]::ReadAllText($etalonPath, $script:HandoverUtf8) | ConvertFrom-Json -AsHashtable
            } catch {
                $etalonData = $null
            }
        }

        $srcLeafName = (Split-Path -Leaf $srcRoot) -replace '[^A-Za-z0-9._-]+', '-'
        $srcLeafName = $srcLeafName.Trim('-')
        if ([string]::IsNullOrWhiteSpace($srcLeafName)) { $srcLeafName = 'project' }
        $safeName = if ($etalonData -and $etalonData.ContainsKey('name') -and -not [string]::IsNullOrWhiteSpace([string]$etalonData['name'])) {
            Resolve-HandoverProjectName -ProjectRoot $metaRoot
        } else {
            $srcLeafName
        }

        $projectId = if ($etalonData -and $etalonData.ContainsKey('projectId')) { [string]$etalonData['projectId'] } else { '' }
        $clientName = if ($etalonData -and $etalonData.ContainsKey('clientName')) { [string]$etalonData['clientName'] } else { '' }
        $tier = if ($etalonData -and $etalonData.ContainsKey('tier')) { [string]$etalonData['tier'] } else { '' }
        $ndaLevel = if ($etalonData -and $etalonData.ContainsKey('ndaLevel')) { [string]$etalonData['ndaLevel'] } else { '' }
        $profiles = if ($etalonData -and $etalonData.ContainsKey('profiles')) { @($etalonData['profiles'] | ForEach-Object { [string]$_ }) } else { @() }
        $isClientContour = [bool]$ClientContour -or ($etalonData -and $etalonData.ContainsKey('clientContour') -and [bool]$etalonData['clientContour']) -or [IO.File]::Exists((Join-Path $metaRoot 'client/SOW.md'))
        $hasMise = [IO.File]::Exists((Join-Path $metaRoot 'mise.toml'))

        $uatFiles = @()
        $uatRes = $null
        if ($IncludeUat) {
            $uatRes = New-DfUatScript -ProjectRoot $metaRoot -ProjectName $safeName
            $uatFiles = @('UAT-SCRIPT.md', 'ACCEPTANCE-ACT.md')
        }

        $releaseNotesFile = $null
        $relRes = $null
        if ($IncludeReleaseNotes) {
            $relRes = New-DfReleaseNotes -ProjectRoot $srcRoot -ProjectName $safeName -CommitSha $resolvedCommitSha
            $releaseNotesFile = 'RELEASE-NOTES.md'
        }

        $retiredChecklistFile = $null
        $retiredMd = $null
        if ($IncludeRetiredChecklist) {
            $retiredMd = New-RetiredChecklistMarkdown -ProjectName $safeName
            $retiredChecklistFile = 'RETIRED-CHECKLIST.md'
        }

        $archiveFileName = "$safeName-handover.zip"
        $archiveSha256 = $null
        $sbomFile = $null
        $sbomSha256 = $null
        $sbomComponentCount = 0
        $sbomBytes = $null
        if (-not $SkipSbom) {
            $sbomRes = New-DfSbom -ProjectRoot $metaRoot
            $sbomJsonText = (($sbomRes.sbom | ConvertTo-Json -Depth 12) -replace "`r`n", "`n").TrimEnd() + "`n"
            $sbomBytes = $script:HandoverUtf8.GetBytes($sbomJsonText)
            $sbomSha256 = $sbomRes.sbomSha256
            $sbomComponentCount = $sbomRes.componentCount
            $sbomFile = 'sbom.cdx.json'
        }
    } catch {
        $operationError = $_
        throw
    } finally {
        if ($null -ne $snapshot) {
            Remove-DfOwnedTempDirectory -Directory $snapshot -PrimaryError $operationError
        }
    }

    $exportedRecordsList = [Collections.Generic.List[object]]::new()
    [long]$totalBytes = 0
    $cleanRoomResult = $null
    $signatureFile = $null
    $keyFingerprint = $null
    $g9ReleaseAuthFile = if ($isClientContour) { 'G9-RELEASE-AUTH.md' } else { $null }
    $g10AcceptanceActFile = if ($isClientContour) { 'G10-ACCEPTANCE-ACT.md' } else { $null }
    $gateSeparation = [ordered]@{
        g7Merge                = 'Code integration onto base branch only'
        g9ReleaseAuthorization = 'Release Authorization (internal verification gate)'
        g10CustomerAcceptance  = 'Customer Acceptance Act (bound to exact archiveSha256)'
        distinctGates          = $true
    }

    if ($DryRun) {
        $batch = $null
        if ($useGitTree -and $null -ne $resolvedCommitSha -and ($sortedCandidates | Where-Object { $null -ne $_['oid'] }).Count -gt 0) {
            $batch = Start-HandoverGitBatchReader -WorkingDirectory $srcRoot
        }
        try {
            foreach ($item in $sortedCandidates) {
                $rel = [string]$item['rel']
                if ($null -ne $item['oid']) {
                    $insp = Read-HandoverGitBatchBlob -BatchReader $batch -Oid ([string]$item['oid']) -RelPath $rel -MaxFileBytes $MaxFileBytes -DestStream $null
                } else {
                    $fsIn = [IO.File]::OpenRead([string]$item['fullPath'])
                    try {
                        $insp = Invoke-HandoverStreamInspectAndCopy -RelPath $rel -SourceStream $fsIn -ExpectedBytes $fsIn.Length -MaxFileBytes $MaxFileBytes -DestStream $null
                    } finally {
                        $fsIn.Dispose()
                    }
                }
                $totalBytes += $insp.bytes
                $exportedRecordsList.Add([ordered]@{
                    path   = $rel
                    sha256 = $insp.sha256
                    bytes  = $insp.bytes
                })
            }
        } finally {
            if ($null -ne $batch) {
                try { $batch.inS.Close() } catch {}
                if (-not $batch.proc.WaitForExit(10000)) { try { $batch.proc.Kill($true) } catch {} }
                $batch.proc.Dispose()
            }
        }
        if (-not [string]::IsNullOrWhiteSpace($SigningKeyPath)) {
            $signatureFile = "$archiveFileName.sig.json"
        }
        $verificationStates = [ordered]@{
            signed            = $false
            archiveIntact     = $false
            signatureVerified = $false
            deployed          = $false
            uatPassed         = $false
            archiveIntegrity  = 'NOT_RUN'
            signatureTrust    = if ($signatureFile) { 'SIGNED_UNVERIFIED' } else { 'UNSIGNED' }
            cleanRoomDeploy   = 'NOT_RUN'
            uatScenarios      = 'NOT_RUN'
        }
    } else {
        $destParent = Split-Path -Parent $destDir
        if ([string]::IsNullOrWhiteSpace($destParent)) {
            $destParent = [IO.Path]::GetPathRoot($destDir)
        }
        if (-not [IO.Directory]::Exists($destParent)) {
            [void][IO.Directory]::CreateDirectory($destParent)
        }
        $destLeaf = Split-Path -Leaf $destDir
        if ([string]::IsNullOrWhiteSpace($destLeaf)) { $destLeaf = 'handover-out' }
        $stagingDir = Join-Path $destParent (".staging-$destLeaf-" + [guid]::NewGuid().ToString('N'))
        [void][IO.Directory]::CreateDirectory($stagingDir)
        try {
            $stagedZipPath = Join-Path $stagingDir $archiveFileName
            $stagedDossierPath = Join-Path $stagingDir 'HANDOVER-DOSSIER.md'
            $stagedShaPath = Join-Path $stagingDir 'MANIFEST.sha256'
            $stagedJsonPath = Join-Path $stagingDir 'HANDOVER-MANIFEST.json'

            $batch = $null
            if ($useGitTree -and $null -ne $resolvedCommitSha -and ($sortedCandidates | Where-Object { $null -ne $_['oid'] }).Count -gt 0) {
                $batch = Start-HandoverGitBatchReader -WorkingDirectory $srcRoot
            }
            $fsZip = [IO.File]::Open($stagedZipPath, [IO.FileMode]::CreateNew, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
            try {
                $zip = [IO.Compression.ZipArchive]::new($fsZip, [IO.Compression.ZipArchiveMode]::Create, $false, $script:HandoverZipUtf8)
                try {
                    foreach ($item in $sortedCandidates) {
                        $rel = [string]$item['rel']
                        $entry = $zip.CreateEntry($rel, [IO.Compression.CompressionLevel]::Optimal)
                        $es = $entry.Open()
                        try {
                            if ($null -ne $item['oid']) {
                                $insp = Read-HandoverGitBatchBlob -BatchReader $batch -Oid ([string]$item['oid']) -RelPath $rel -MaxFileBytes $MaxFileBytes -DestStream $es
                            } else {
                                $fsIn = [IO.File]::OpenRead([string]$item['fullPath'])
                                try {
                                    $actualLen = $fsIn.Length
                                    if ($actualLen -gt $MaxFileBytes) { throw "HANDOVER_FILE_TOO_LARGE:$rel" }
                                    $insp = Invoke-HandoverStreamInspectAndCopy -RelPath $rel -SourceStream $fsIn -ExpectedBytes $actualLen -MaxFileBytes $MaxFileBytes -DestStream $es
                                } finally {
                                    $fsIn.Dispose()
                                }
                            }
                        } finally {
                            $es.Dispose()
                        }
                        $totalBytes += $insp.bytes
                        $exportedRecordsList.Add([ordered]@{
                            path   = $rel
                            sha256 = $insp.sha256
                            bytes  = $insp.bytes
                        })
                    }

                    $dossierText = New-HandoverDossierMarkdown `
                        -ProjectName $safeName `
                        -ProjectId $projectId `
                        -ClientName $clientName `
                        -Tier $tier `
                        -NdaLevel $ndaLevel `
                        -DeliveryMode $DeliveryMode `
                        -Profiles $profiles `
                        -HasMise $hasMise `
                        -FileCount $exportedRecordsList.Count `
                        -TotalBytes $totalBytes `
                        -IncludeUat ([bool]$IncludeUat) `
                        -IncludeReleaseNotes ([bool]$IncludeReleaseNotes) `
                        -IncludeRetiredChecklist ([bool]$IncludeRetiredChecklist) `
                        -CommitSha $resolvedCommitSha `
                        -SourceMode $sourceMode `
                        -SourceNotice $sourceNotice

                    $manifestLines = [Collections.Generic.List[string]]::new()
                    foreach ($rec in $exportedRecordsList) {
                        $manifestLines.Add("$($rec['sha256'])  $($rec['path'])")
                    }
                    $manifestText = if ($manifestLines.Count -gt 0) { ($manifestLines -join "`n") + "`n" } else { '' }

                    $dossierBytes = $script:HandoverUtf8.GetBytes($dossierText)
                    $shaListBytes = $script:HandoverUtf8.GetBytes($manifestText)
                    [IO.File]::WriteAllBytes($stagedDossierPath, $dossierBytes)
                    [IO.File]::WriteAllBytes($stagedShaPath, $shaListBytes)

                    $metaEntries = [Collections.Generic.List[hashtable]]::new()
                    $metaEntries.Add(@{ name = 'HANDOVER-DOSSIER.md'; bytes = $dossierBytes })
                    $metaEntries.Add(@{ name = 'MANIFEST.sha256'; bytes = $shaListBytes })
                    if ($null -ne $sbomBytes) {
                        [IO.File]::WriteAllBytes((Join-Path $stagingDir $sbomFile), $sbomBytes)
                        $metaEntries.Add(@{ name = $sbomFile; bytes = $sbomBytes })
                    }
                    if ($null -ne $uatRes) {
                        $uatBytes = $script:HandoverUtf8.GetBytes($uatRes.uatMarkdown)
                        $actBytes = $script:HandoverUtf8.GetBytes($uatRes.acceptanceActMarkdown)
                        [IO.File]::WriteAllBytes((Join-Path $stagingDir 'UAT-SCRIPT.md'), $uatBytes)
                        [IO.File]::WriteAllBytes((Join-Path $stagingDir 'ACCEPTANCE-ACT.md'), $actBytes)
                        $metaEntries.Add(@{ name = 'UAT-SCRIPT.md'; bytes = $uatBytes })
                        $metaEntries.Add(@{ name = 'ACCEPTANCE-ACT.md'; bytes = $actBytes })
                    }
                    if ($null -ne $relRes) {
                        $relBytes = $script:HandoverUtf8.GetBytes($relRes.markdown)
                        [IO.File]::WriteAllBytes((Join-Path $stagingDir 'RELEASE-NOTES.md'), $relBytes)
                        $metaEntries.Add(@{ name = 'RELEASE-NOTES.md'; bytes = $relBytes })
                    }
                    if (-not [string]::IsNullOrWhiteSpace($retiredMd)) {
                        $retBytes = $script:HandoverUtf8.GetBytes($retiredMd)
                        [IO.File]::WriteAllBytes((Join-Path $stagingDir 'RETIRED-CHECKLIST.md'), $retBytes)
                        $metaEntries.Add(@{ name = 'RETIRED-CHECKLIST.md'; bytes = $retBytes })
                    }

                    foreach ($meta in $metaEntries) {
                        $me = $zip.CreateEntry($meta.name, [IO.Compression.CompressionLevel]::Optimal)
                        $ms = $me.Open()
                        try { $ms.Write($meta.bytes, 0, $meta.bytes.Length) } finally { $ms.Dispose() }
                    }
                } finally {
                    $zip.Dispose()
                }
            } finally {
                $fsZip.Dispose()
                if ($null -ne $batch) {
                    try { $batch.inS.Close() } catch {}
                    if (-not $batch.proc.WaitForExit(10000)) { try { $batch.proc.Kill($true) } catch {} }
                    $batch.proc.Dispose()
                }
            }

            $archiveSha256 = Get-HandoverFileSha256Hex -FilePath $stagedZipPath
            if (-not [string]::IsNullOrWhiteSpace($SigningKeyPath)) {
                $sigRes = New-DfArtifactSignature -ArtifactPath $stagedZipPath -PrivateKeyPath $SigningKeyPath -Signer $Signer
                $signatureFile = [IO.Path]::GetFileName($sigRes.signaturePath)
                $keyFingerprint = $sigRes.keyFingerprintSha256
            }

            if ($CleanRoomVerify) {
                $crArgs = @{
                    ArchivePath  = $stagedZipPath
                    DeliveryMode = $DeliveryMode
                    RequireSbom  = (-not $SkipSbom)
                    RequireUat   = ([bool]$IncludeUat)
                }
                if (-not [string]::IsNullOrWhiteSpace($keyFingerprint)) {
                    $crArgs['ExpectedKeyFingerprint'] = $keyFingerprint
                    $crArgs['RequirePinnedKey'] = $true
                }
                $cleanRoomResult = Test-DfCleanRoomHandover @crArgs
                if ($cleanRoomResult.status -cne 'pass') {
                    throw 'HANDOVER_CLEANROOM_FAILED'
                }
            }

            $isSigned = ($null -ne $signatureFile)
            $verificationStates = if ($null -ne $cleanRoomResult) {
                [ordered]@{
                    signed            = $isSigned
                    archiveIntact     = $cleanRoomResult.archiveIntact
                    signatureVerified = $cleanRoomResult.signatureVerified
                    deployed          = $cleanRoomResult.deployed
                    uatPassed         = $cleanRoomResult.uatPassed
                    archiveIntegrity  = $cleanRoomResult.archiveIntegrity
                    signatureTrust    = $cleanRoomResult.signatureTrust
                    cleanRoomDeploy   = $cleanRoomResult.cleanRoomDeploy
                    uatScenarios      = $cleanRoomResult.uatScenarios
                }
            } else {
                [ordered]@{
                    signed            = $isSigned
                    archiveIntact     = $false
                    signatureVerified = $false
                    deployed          = $false
                    uatPassed         = $false
                    archiveIntegrity  = 'NOT_RUN'
                    signatureTrust    = if ($isSigned) { 'SIGNED_UNVERIFIED' } else { 'UNSIGNED' }
                    cleanRoomDeploy   = 'NOT_RUN'
                    uatScenarios      = 'NOT_RUN'
                }
            }

            if ($isClientContour) {
                $g9Md = @(
                    "# Release Authorization (Gate G9): $safeName",
                    '',
                    '- **Gate Role:** G9 Release Authorization (strictly distinct from G7 Merge and G10 Customer Acceptance).',
                    "- **Delivery Mode:** $DeliveryMode",
                    "- **Archive File:** ``$archiveFileName``",
                    "- **Exact Archive SHA-256:** ``$archiveSha256``",
                    "- **SBOM SHA-256:** ``$(if ($sbomSha256) { $sbomSha256 } else { 'SKIPPED' })``",
                    '- **Open P0/P1 Without Signed Waiver:** UNVERIFIED_DURING_EXPORT',
                    '- **Authorization Status:** DRAFT_PENDING_G9_REVIEW'
                ) -join "`n"
                $g10Md = @(
                    "# Customer Acceptance Act (Gate G10): $safeName",
                    '',
                    "- **Client:** $(if ($clientName) { $clientName } else { 'client' })",
                    '- **Gate Role:** G10 Customer Acceptance Act (bound to exact package digest; requires prior G9 authorization).',
                    "- **Archive File:** ``$archiveFileName``",
                    "- **Exact Package SHA-256 Digest:** ``$archiveSha256``",
                    "- **Prerequisite G9 File:** ``G9-RELEASE-AUTH.md``",
                    '- **Zero Unverified Claims Guard:** NOT_VERIFIED_BY_EXPORT',
                    '- **Customer Acceptance Status:** PENDING_G10_SIGNATURE'
                ) -join "`n"
                [IO.File]::WriteAllBytes((Join-Path $stagingDir $g9ReleaseAuthFile), $script:HandoverUtf8.GetBytes($g9Md + "`n"))
                [IO.File]::WriteAllBytes((Join-Path $stagingDir $g10AcceptanceActFile), $script:HandoverUtf8.GetBytes($g10Md + "`n"))
            }

            $exportedRecords = @($exportedRecordsList)
            $manifestObj = [ordered]@{
                schemaVersion        = 1
                projectName          = $safeName
                projectId            = $projectId
                clientName           = $clientName
                clientContour        = $isClientContour
                tier                 = $tier
                ndaLevel             = $ndaLevel
                deliveryMode         = $DeliveryMode
                sourceMode           = $sourceMode
                commitSha            = $resolvedCommitSha
                trackedOnly          = $useGitTree
                gateSeparation       = $gateSeparation
                verificationStates   = $verificationStates
                profiles             = @($profiles)
                fileCount            = $exportedRecords.Count
                totalBytes           = $totalBytes
                excludedCount        = $excludedCount
                sbomFile             = $sbomFile
                sbomSha256           = $sbomSha256
                sbomComponentCount   = $sbomComponentCount
                uatFiles             = @($uatFiles)
                releaseNotesFile     = $releaseNotesFile
                retiredChecklistFile = $retiredChecklistFile
                g9ReleaseAuthFile    = $g9ReleaseAuthFile
                g10AcceptanceActFile = $g10AcceptanceActFile
                cleanRoom            = $cleanRoomResult
                signed               = $isSigned
                signatureFile        = $signatureFile
                keyFingerprintSha256 = $keyFingerprint
                archiveFile          = $archiveFileName
                archiveSha256        = $archiveSha256
                files                = $exportedRecords
            }
            if ($sourceNotice) { $manifestObj.Insert(1, 'sourceNotice', $sourceNotice) }
            $manifestJson = (($manifestObj | ConvertTo-Json -Depth 10) -replace "`r`n", "`n") + "`n"
            [IO.File]::WriteAllBytes($stagedJsonPath, $script:HandoverUtf8.GetBytes($manifestJson))

            # Commit staged artifacts to OutDir via a single atomic directory swap on the same volume
            $removedPreExistingEmpty = $false
            if ([IO.Directory]::Exists($destDir)) {
                $existingAfter = @(Get-ChildItem -LiteralPath $destDir -Force | Select-Object -First 1)
                if ($existingAfter.Count -gt 0) {
                    throw 'HANDOVER_OUTDIR_NOT_EMPTY'
                }
                [IO.Directory]::Delete($destDir, $false)
                $removedPreExistingEmpty = $true
            }
            try {
                [IO.Directory]::Move($stagingDir, $destDir)
            } catch {
                if ($removedPreExistingEmpty -and -not [IO.Directory]::Exists($destDir)) {
                    [void][IO.Directory]::CreateDirectory($destDir)
                }
                throw
            }
        } finally {
            if ([IO.Directory]::Exists($stagingDir)) {
                Remove-Item -LiteralPath $stagingDir -Recurse -Force
            }
        }
    }

    $exportedRecords = @($exportedRecordsList)
    $finalSigned = (-not $DryRun) -and ($null -ne $signatureFile)
    $result = [ordered]@{
        status               = if ($DryRun) { 'dry_run' } else { 'exported' }
        projectRoot          = $srcRoot
        outDir               = $destDir
        projectName          = $safeName
        clientContour        = $isClientContour
        deliveryMode         = $DeliveryMode
        sourceMode           = $sourceMode
        commitSha            = $resolvedCommitSha
        trackedOnly          = $useGitTree
        gateSeparation       = $gateSeparation
        verificationStates   = $verificationStates
        fileCount            = $exportedRecords.Count
        totalBytes           = $totalBytes
        excludedCount        = $excludedCount
        sbomFile             = $sbomFile
        sbomSha256           = $sbomSha256
        sbomComponentCount   = $sbomComponentCount
        uatFiles             = @($uatFiles)
        releaseNotesFile     = $releaseNotesFile
        retiredChecklistFile = $retiredChecklistFile
        g9ReleaseAuthFile    = $g9ReleaseAuthFile
        g10AcceptanceActFile = $g10AcceptanceActFile
        cleanRoom            = $cleanRoomResult
        signed               = $finalSigned
        signatureFile        = $signatureFile
        keyFingerprintSha256 = $keyFingerprint
        archiveFile          = $archiveFileName
        archiveSha256        = $archiveSha256
        files                = $exportedRecords
    }
    # Keep the qualification next to status in the CLI and the dashboard preview.
    if ($sourceNotice) { $result.Insert(1, 'sourceNotice', $sourceNotice) }
    return [pscustomobject]$result
}

function Get-HandoverClaimField {
    param(
        [AllowNull()][object]$Item,
        [Parameter(Mandatory)][string[]]$Names
    )
    if ($null -eq $Item) { return $null }
    foreach ($n in $Names) {
        if ($Item -is [System.Collections.IDictionary]) {
            if ($Item.Contains($n) -and $null -ne $Item[$n]) { return $Item[$n] }
        } elseif ($Item.PSObject.Properties[$n] -and $null -ne $Item.PSObject.Properties[$n].Value) {
            return $Item.PSObject.Properties[$n].Value
        }
    }
    return $null
}

function Read-HandoverJsonObjectFile {
    param(
        [Parameter(Mandatory)][string]$Path,
        [Parameter(Mandatory)][string]$ErrorCode
    )
    $resolved = Assert-HandoverLocalPath -Path $Path -MustExist $true
    try {
        $raw = [IO.File]::ReadAllText($resolved, $script:HandoverUtf8)
        $doc = [System.Text.Json.JsonDocument]::Parse($raw)
        $doc.Dispose()
        $obj = $raw | ConvertFrom-Json -AsHashtable -DateKind String -NoEnumerate -ErrorAction Stop
        if ($obj -isnot [System.Collections.IDictionary]) { throw $ErrorCode }
        return $obj
    } catch {
        throw $ErrorCode
    }
}

function Resolve-HandoverTrustedApprovalKeys {
    param(
        [AllowNull()][System.Collections.IDictionary]$InlineKeys,
        [string]$KeysPath,
        [AllowNull()][System.Collections.IDictionary]$PolicyManifest
    )

    $merged = @{}
    if ($null -ne $PolicyManifest -and $PolicyManifest.Contains('trustedApprovalKeys') -and ($PolicyManifest['trustedApprovalKeys'] -is [System.Collections.IDictionary])) {
        foreach ($kv in $PolicyManifest['trustedApprovalKeys'].GetEnumerator()) {
            if ($kv.Key -is [string] -and $kv.Value -is [string] -and -not [string]::IsNullOrWhiteSpace($kv.Value)) {
                $merged[$kv.Key.Trim()] = $kv.Value
            }
        }
    }
    if (-not [string]::IsNullOrWhiteSpace($KeysPath)) {
        $fileObj = Read-HandoverJsonObjectFile -Path $KeysPath -ErrorCode 'CLAIMS_TRUSTED_KEYS_INVALID'
        $map = if ($fileObj.Contains('keys') -and ($fileObj['keys'] -is [System.Collections.IDictionary])) { $fileObj['keys'] } else { $fileObj }
        foreach ($kv in $map.GetEnumerator()) {
            if ($kv.Key -is [string] -and $kv.Value -is [string] -and -not [string]::IsNullOrWhiteSpace($kv.Value)) {
                $merged[$kv.Key.Trim()] = $kv.Value
            }
        }
    }
    if ($null -ne $InlineKeys) {
        foreach ($kv in $InlineKeys.GetEnumerator()) {
            if ($kv.Key -is [string] -and $kv.Value -is [string] -and -not [string]::IsNullOrWhiteSpace($kv.Value)) {
                $merged[$kv.Key.Trim()] = $kv.Value
            }
        }
    }
    return $merged
}

function Test-HandoverSignedGateApproval {
    param(
        [Parameter(Mandatory)][string]$ApprovalPath,
        [Parameter(Mandatory)][ValidateSet('G9', 'G10')][string]$ExpectedGate,
        [Parameter(Mandatory)][string]$ExpectedCommitSha,
        [Parameter(Mandatory)][string]$ExpectedArtifactSha256,
        [Parameter(Mandatory)][datetimeoffset]$AsOfUtc,
        [Parameter(Mandatory)][System.Collections.IDictionary]$TrustedKeys
    )

    $obj = Read-HandoverJsonObjectFile -Path $ApprovalPath -ErrorCode "CLAIMS_${ExpectedGate}_SIGNATURE_INVALID"
    $payload = [ordered]@{}
    foreach ($field in @('gate', 'approvedBy', 'role', 'commitSha', 'artifactSha256', 'expiresAt')) {
        $v = Get-HandoverClaimField -Item $obj -Names @($field)
        if ($v -isnot [string] -or [string]::IsNullOrWhiteSpace($v)) { return $false }
        $payload[$field] = $v
    }
    $sigB64 = Get-HandoverClaimField -Item $obj -Names @('signatureBase64')
    if ($sigB64 -isnot [string] -or [string]::IsNullOrWhiteSpace($sigB64)) { return $false }

    $allowedRoles = if ($ExpectedGate -ceq 'G9') { @('owner', 'release-authority') } else { @('customer', 'client-approver', 'owner') }
    if ($payload.gate -cne $ExpectedGate -or
        $payload.role -cnotin $allowedRoles -or
        $payload.commitSha -cne $ExpectedCommitSha -or
        $payload.artifactSha256 -cne $ExpectedArtifactSha256 -or
        -not $TrustedKeys.Contains($payload.role)) {
        return $false
    }

    $expires = [datetimeoffset]::MinValue
    $culture = [Globalization.CultureInfo]::InvariantCulture
    if ($payload.expiresAt -cnotmatch '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?(?:Z|[+-]\d{2}:\d{2})$' -or
        -not [datetimeoffset]::TryParse($payload.expiresAt, $culture, [Globalization.DateTimeStyles]::None, [ref]$expires) -or
        $expires -le $AsOfUtc) {
        return $false
    }

    $ec = [Security.Cryptography.ECDsa]::Create()
    try {
        $ec.ImportFromPem([string]$TrustedKeys[$payload.role])
        $ecParams = $ec.ExportParameters($false)
        $oid = if ($null -ne $ecParams.Curve.Oid) { [string]$ecParams.Curve.Oid.Value } else { '' }
        if ($ec.KeySize -ne 256 -or $oid -cne '1.2.840.10045.3.1.7') { return $false }
        $sigBytes = [Convert]::FromBase64String($sigB64)
        $msgBytes = $script:HandoverUtf8.GetBytes(($payload | ConvertTo-Json -Compress))
        return $ec.VerifyData($msgBytes, $sigBytes, [Security.Cryptography.HashAlgorithmName]::SHA256)
    } catch {
        return $false
    } finally {
        $ec.Dispose()
    }
}

function Test-DfDeliveryClaimsGuard {
    <#
    .SYNOPSIS
    Verifies delivery claims against exact commit and package digests, protected policy manifests, signed G9/G10 approvals, required checks, and artifact-bound waivers.
    .DESCRIPTION
    Strict and ClientContour require integer schemaVersion 2 and on-disk ArchivePath verification.
    PolicyManifestPath, G9ApprovalPath, and G10ApprovalPath bind claims to external protected artifacts rather than self-reported JSON booleans alone.
    #>
    [CmdletBinding()]
    param(
        [object]$SchemaVersion,
        [object]$ExpectedCommitSha,
        [object]$ReportedCommitSha,
        [object]$TestedPackageSha256,
        [object]$ArtifactPackageSha256,
        [string]$ArchivePath,
        [string]$PolicyManifestPath,
        [string]$G9ApprovalPath,
        [string]$G10ApprovalPath,
        [System.Collections.IDictionary]$TrustedApprovalKeys,
        [string]$TrustedApprovalKeysPath,
        [switch]$RequireSignedApprovals,
        [AllowEmptyCollection()][object[]]$RequiredCheckIds = @(),
        [AllowEmptyCollection()][object[]]$Checks = @(),
        [AllowEmptyCollection()][object[]]$OpenDefects = @(),
        [AllowEmptyCollection()][object[]]$Waivers = @(),
        [datetimeoffset]$AsOfUtc = [datetimeoffset]::UtcNow,
        [switch]$Strict,
        [switch]$ClientContour,
        [object]$G7Merged = $false,
        [object]$ReleaseAuthorizedG9 = $false,
        [object]$CustomerAcceptedG10 = $false
    )

    $findings = [Collections.Generic.List[object]]::new()
    function Add-ClaimError([string]$Code, [string]$Target, [string]$Message) {
        $findings.Add([ordered]@{ severity = 'ERROR'; code = $Code; target = $Target; message = $Message })
    }

    if (($Strict -or $ClientContour) -and
        (($SchemaVersion -isnot [int] -and $SchemaVersion -isnot [long]) -or $SchemaVersion -ne 2)) {
        Add-ClaimError 'CLAIMS_SCHEMA_VERSION' 'schemaVersion' 'Strict delivery claims require integer schemaVersion 2.'
    }

    if ($ExpectedCommitSha -isnot [string] -or $ExpectedCommitSha -cnotmatch '\A[0-9a-f]{40}\z' -or
        $ReportedCommitSha -isnot [string] -or $ExpectedCommitSha -cne $ReportedCommitSha) {
        Add-ClaimError 'CLAIMS_COMMIT_SHA_MISMATCH' 'commit_sha' 'Expected and reported commits must have the same 40-character lowercase hexadecimal SHA.'
    }
    if ($TestedPackageSha256 -isnot [string] -or $TestedPackageSha256 -cnotmatch '\A[0-9a-f]{64}\z' -or
        $ArtifactPackageSha256 -isnot [string] -or $TestedPackageSha256 -cne $ArtifactPackageSha256) {
        Add-ClaimError 'CLAIMS_PACKAGE_SHA_MISMATCH' 'archiveSha256' 'Tested and delivered packages must have the same 64-character lowercase hexadecimal SHA-256.'
    }

    $archiveChecked = $false
    $hasArchivePath = $PSBoundParameters.ContainsKey('ArchivePath') -and -not [string]::IsNullOrWhiteSpace($ArchivePath)
    if ($hasArchivePath) {
        try {
            $localArchive = Assert-HandoverLocalPath -Path $ArchivePath -MustExist $true
            $stream = [IO.File]::OpenRead($localArchive)
            try {
                $archiveDigest = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($stream)).ToLowerInvariant()
            } finally {
                $stream.Dispose()
            }
            if ($archiveDigest -cne $ArtifactPackageSha256) {
                Add-ClaimError 'CLAIMS_ARCHIVE_SHA_MISMATCH' 'archiveSha256' 'The archive on disk does not match the artifact package digest.'
            } else {
                $archiveChecked = $true
            }
        } catch {
            Add-ClaimError 'CLAIMS_ARCHIVE_UNREADABLE' 'archiveSha256' 'The archive could not be read for digest verification.'
        }
    } elseif ($Strict -or $ClientContour) {
        Add-ClaimError 'CLAIMS_ARCHIVE_PATH_REQUIRED' 'archivePath' 'Strict and ClientContour delivery claims require -ArchivePath to verify the on-disk archive digest.'
    }

    $policyObj = $null
    $policyBound = $false
    $policyRequiredCheckIds = [Collections.Generic.List[string]]::new()
    if (-not [string]::IsNullOrWhiteSpace($PolicyManifestPath)) {
        try {
            $policyObj = Read-HandoverJsonObjectFile -Path $PolicyManifestPath -ErrorCode 'CLAIMS_POLICY_MANIFEST_INVALID'
            $policyBound = $true
            if ($policyObj.Contains('expectedCommitSha') -and ($policyObj['expectedCommitSha'] -is [string]) -and -not [string]::IsNullOrWhiteSpace($policyObj['expectedCommitSha'])) {
                if ([string]$policyObj['expectedCommitSha'] -cne [string]$ExpectedCommitSha) {
                    Add-ClaimError 'CLAIMS_POLICY_COMMIT_MISMATCH' 'expectedCommitSha' 'Expected commit SHA does not match the protected policy manifest.'
                }
            }
            if ($policyObj.Contains('requiredCheckIds')) {
                if ($policyObj['requiredCheckIds'] -isnot [array] -or $policyObj['requiredCheckIds'].Count -eq 0) {
                    Add-ClaimError 'CLAIMS_POLICY_MANIFEST_INVALID' 'requiredCheckIds' 'Protected policy manifest must define a nonempty requiredCheckIds array.'
                } else {
                    foreach ($pidItem in $policyObj['requiredCheckIds']) {
                        if ($pidItem -is [string] -and -not [string]::IsNullOrWhiteSpace($pidItem)) {
                            $policyRequiredCheckIds.Add($pidItem)
                        }
                    }
                }
            }
            if ($policyObj.Contains('requireSignedApprovals') -and ($policyObj['requireSignedApprovals'] -is [bool]) -and $policyObj['requireSignedApprovals']) {
                $RequireSignedApprovals = $true
            }
        } catch {
            Add-ClaimError 'CLAIMS_POLICY_MANIFEST_INVALID' 'policyManifestPath' 'Protected policy manifest could not be read or is invalid JSON.'
        }
    }

    $g7Confirmed = $G7Merged -is [bool] -and $G7Merged
    $g9Confirmed = $ReleaseAuthorizedG9 -is [bool] -and $ReleaseAuthorizedG9
    $g10Confirmed = $CustomerAcceptedG10 -is [bool] -and $CustomerAcceptedG10
    if (-not $g7Confirmed) {
        Add-ClaimError 'CLAIMS_G7_REQUIRED' 'G7' 'Delivery claims require explicit G7 merge completion.'
    }
    if (-not $g9Confirmed) {
        Add-ClaimError 'CLAIMS_G9_REQUIRED' 'G9' 'Delivery claims require explicit G9 release authorization.'
    }
    if ($CustomerAcceptedG10 -isnot [bool]) {
        Add-ClaimError 'CLAIMS_G10_INVALID' 'G10' 'Customer acceptance must be a boolean.'
    }
    if ($g10Confirmed -and -not $g9Confirmed) {
        Add-ClaimError 'CLAIMS_G10_WITHOUT_G9' 'G10' 'Gate G10 Customer Acceptance Act cannot be signed without prior G9 Release Authorization.'
    }
    if ($g10Confirmed -and -not $g7Confirmed) {
        Add-ClaimError 'CLAIMS_G10_WITHOUT_G7' 'G10' 'Gate G10 Customer Acceptance Act requires G7 Merge completion first.'
    }

    $trustedKeysMap = @{}
    $keysError = $false
    try {
        $trustedKeysMap = Resolve-HandoverTrustedApprovalKeys -InlineKeys $TrustedApprovalKeys -KeysPath $TrustedApprovalKeysPath -PolicyManifest $policyObj
    } catch {
        $keysError = $true
        Add-ClaimError 'CLAIMS_TRUSTED_KEYS_INVALID' 'trustedApprovalKeysPath' 'Trusted approval keys file is unreadable or invalid JSON.'
    }

    $needG9Sig = [bool]$RequireSignedApprovals -or -not [string]::IsNullOrWhiteSpace($G9ApprovalPath)
    $needG10Sig = (-not [string]::IsNullOrWhiteSpace($G10ApprovalPath)) -or ([bool]$RequireSignedApprovals -and $g10Confirmed)
    $g9SigVerified = $false
    $g10SigVerified = $false
    if ($needG9Sig) {
        if ($keysError -or [string]::IsNullOrWhiteSpace($G9ApprovalPath) -or
            -not (Test-HandoverSignedGateApproval -ApprovalPath $G9ApprovalPath -ExpectedGate 'G9' -ExpectedCommitSha ([string]$ExpectedCommitSha) -ExpectedArtifactSha256 ([string]$ArtifactPackageSha256) -AsOfUtc $AsOfUtc -TrustedKeys $trustedKeysMap)) {
            Add-ClaimError 'CLAIMS_G9_SIGNATURE_INVALID' 'G9' 'Signed G9 Release Authorization artifact is missing or failed ECDSA P-256 verification.'
        } else {
            $g9SigVerified = $true
        }
    }
    if ($needG10Sig) {
        if ($keysError -or [string]::IsNullOrWhiteSpace($G10ApprovalPath) -or
            -not (Test-HandoverSignedGateApproval -ApprovalPath $G10ApprovalPath -ExpectedGate 'G10' -ExpectedCommitSha ([string]$ExpectedCommitSha) -ExpectedArtifactSha256 ([string]$ArtifactPackageSha256) -AsOfUtc $AsOfUtc -TrustedKeys $trustedKeysMap)) {
            Add-ClaimError 'CLAIMS_G10_SIGNATURE_INVALID' 'G10' 'Signed G10 Customer Acceptance Act artifact is missing or failed ECDSA P-256 verification.'
        } else {
            $g10SigVerified = $true
        }
        if ($ClientContour -and -not $g9SigVerified) {
            Add-ClaimError 'CLAIMS_G9_REQUIRED_BEFORE_G10' 'G9' 'G10 customer acceptance requires a verified G9 Release Authorization on the same archive.'
        }
    }
    $signedGatesVerified = if ($needG9Sig -or $needG10Sig) {
        ((-not $needG9Sig) -or $g9SigVerified) -and ((-not $needG10Sig) -or $g10SigVerified)
    } else {
        $false
    }

    $requiredIds = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    $reportedIds = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    if (-not $RequiredCheckIds -and $policyRequiredCheckIds.Count -eq 0) {
        Add-ClaimError 'CLAIMS_REQUIRED_CHECK_IDS' 'requiredCheckIds' 'A nonempty list of required check IDs is mandatory.'
    }
    foreach ($id in $RequiredCheckIds) {
        if ($id -isnot [string] -or [string]::IsNullOrWhiteSpace($id)) {
            Add-ClaimError 'CLAIMS_REQUIRED_CHECK_IDS' 'requiredCheckIds' 'Each required check ID must be a nonempty string.'
        } else {
            [void]$requiredIds.Add($id)
        }
    }
    foreach ($pidReq in $policyRequiredCheckIds) {
        if (-not $requiredIds.Contains($pidReq)) {
            Add-ClaimError 'CLAIMS_POLICY_CHECK_MISSING' $pidReq 'Claims dropped a requiredCheckId enforced by the protected policy manifest.'
        }
        [void]$requiredIds.Add($pidReq)
    }
    foreach ($check in $Checks) {
        $id = Get-HandoverClaimField -Item $check -Names @('id', 'name', 'check')
        $required = Get-HandoverClaimField -Item $check -Names @('required')
        $listed = $id -is [string] -and $requiredIds.Contains($id)
        if ($listed) { [void]$reportedIds.Add($id) }
        if ($listed -or $required -isnot [bool] -or $required) {
            $status = Get-HandoverClaimField -Item $check -Names @('status')
            $commit = Get-HandoverClaimField -Item $check -Names @('commitSha')
            if ($status -isnot [string] -or $status.ToUpperInvariant() -cne 'PASS' -or
                $commit -isnot [string] -or $commit -cne $ExpectedCommitSha) {
                Add-ClaimError 'CLAIMS_UNVERIFIED_CHECK' ([string]$id) 'Required checks must report PASS for the expected commit.'
            }
        }
    }
    foreach ($id in $requiredIds) {
        if (-not $reportedIds.Contains($id)) {
            Add-ClaimError 'CLAIMS_REQUIRED_CHECK_MISSING' $id 'The required check is missing from the report.'
        }
    }

    $waiverById = @{}
    $dateCulture = [Globalization.CultureInfo]::InvariantCulture
    $dateStyle = [Globalization.DateTimeStyles]::AssumeUniversal
    foreach ($waiver in $Waivers) {
        $fields = @{}
        foreach ($field in @('defectId', 'author', 'role', 'reason', 'approvedAt', 'expiresAt', 'artifactSha256')) {
            $value = Get-HandoverClaimField -Item $waiver -Names @($field)
            if ($value -is [string] -and -not [string]::IsNullOrWhiteSpace($value)) {
                $fields[$field] = $value
            }
        }
        $approvedAt = [datetimeoffset]::MinValue
        $expiresAt = [datetimeoffset]::MinValue
        if ($fields.Count -ne 7 -or $fields.role -cnotin @('owner', 'release-authority') -or
            $fields.artifactSha256 -cne $ArtifactPackageSha256 -or
            -not [datetimeoffset]::TryParse($fields.approvedAt, $dateCulture, $dateStyle, [ref]$approvedAt) -or
            -not [datetimeoffset]::TryParse($fields.expiresAt, $dateCulture, $dateStyle, [ref]$expiresAt) -or
            $approvedAt -gt $AsOfUtc -or $expiresAt -le $AsOfUtc) {
            Add-ClaimError 'CLAIMS_INVALID_WAIVER' 'waivers' 'Each waiver must name an authorized approver, be in effect, and bind to the artifact digest.'
        } else {
            $waiverById[$fields.defectId] = $true
        }
    }

    foreach ($defect in $OpenDefects) {
        $id = Get-HandoverClaimField -Item $defect -Names @('id', 'defectId', 'defect_id')
        $severity = Get-HandoverClaimField -Item $defect -Names @('severity', 'priority')
        $status = Get-HandoverClaimField -Item $defect -Names @('status', 'state')
        if ($id -isnot [string] -or [string]::IsNullOrWhiteSpace($id) -or
            $severity -isnot [string] -or [string]::IsNullOrWhiteSpace($severity) -or
            $status -isnot [string] -or [string]::IsNullOrWhiteSpace($status)) {
            Add-ClaimError 'CLAIMS_INVALID_DEFECT' 'openDefects' 'Each defect must have an ID, severity, and status.'
        } elseif ($severity.Trim() -in @('P0', 'P1') -and $status.Trim() -notin @('closed', 'resolved', 'fixed') -and
            -not $waiverById.ContainsKey($id)) {
            Add-ClaimError 'CLAIMS_OPEN_P0_P1_WITHOUT_WAIVER' $id 'An open P0/P1 defect lacks a valid artifact-bound waiver.'
        }
    }

    $verificationScope = if (-not $hasArchivePath) {
        'schema_only_archive_unchecked'
    } elseif ($signedGatesVerified) {
        'archive_and_signed_gates'
    } elseif ($policyBound) {
        'archive_bound_policy'
    } else {
        'archive_bound'
    }

    $diagPass = ($findings.Count -eq 0)
    $releaseEligible = $diagPass -and $archiveChecked -and $policyBound -and $g9SigVerified
    $customerAccepted = $releaseEligible -and $g10SigVerified
    $nextRequiredGate = if ($customerAccepted) {
        'NONE'
    } elseif ($releaseEligible) {
        'G10_CUSTOMER_ACCEPTANCE'
    } elseif ($diagPass -and $archiveChecked -and $policyBound) {
        'G9_RELEASE_AUTHORIZATION'
    } else {
        'POLICY_AND_ARCHIVE_BINDING'
    }

    return [pscustomobject][ordered]@{
        schemaVersion       = 1
        controlId           = 'ADR-04'
        status              = if ($findings.Count -eq 0) { 'pass' } else { 'fail' }
        verified            = ($findings.Count -eq 0)
        verificationScope   = $verificationScope
        archiveChecked      = $archiveChecked
        policyBound         = $policyBound
        signedGatesVerified = $signedGatesVerified
        deliveryReadiness   = [ordered]@{
            diagnosticVerified   = $diagPass
            releaseEligible      = $releaseEligible
            customerAccepted     = $customerAccepted
            g9SignatureVerified  = $g9SigVerified
            g10SignatureVerified = $g10SigVerified
            nextRequiredGate     = $nextRequiredGate
        }
        clientContour       = [bool]$ClientContour
        gateSeparation      = [ordered]@{
            g7Merge                = $g7Confirmed
            g9ReleaseAuthorization = $g9Confirmed
            g10CustomerAcceptance  = $g10Confirmed
            distinctGates          = $true
        }
        errorCount          = $findings.Count
        findings            = $findings.ToArray()
    }
}


function Test-DfInstalledArtifactSmokeVerify {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ManifestPath,
        [Parameter(Mandatory)][string]$TestedArtifactSha256,
        [Parameter(Mandatory)][string]$SmokeCommandResult
    )

    if (-not (Test-Path -LiteralPath $ManifestPath -PathType Leaf)) {
        return [pscustomobject][ordered]@{ status = 'fail'; verified = $false; reason = 'MANIFEST_MISSING' }
    }
    if ($TestedArtifactSha256 -notmatch '\A[0-9a-f]{64}\z') {
        return [pscustomobject][ordered]@{ status = 'fail'; verified = $false; reason = 'INVALID_TESTED_ARTIFACT_SHA256' }
    }
    $raw = $null
    try {
        $text = [IO.File]::ReadAllText($ManifestPath, $script:HandoverUtf8)
        if (-not [string]::IsNullOrWhiteSpace($text)) {
            $raw = $text | ConvertFrom-Json -AsHashtable
        }
    } catch {
        return [pscustomobject][ordered]@{ status = 'fail'; verified = $false; reason = 'MANIFEST_JSON_INVALID' }
    }
    if ($raw -isnot [System.Collections.IDictionary]) {
        return [pscustomobject][ordered]@{ status = 'fail'; verified = $false; reason = 'MANIFEST_JSON_INVALID' }
    }

    $matchedCount = 0
    if ($raw.ContainsKey('archiveSha256') -and [string]$raw['archiveSha256'] -ceq $TestedArtifactSha256) {
        $matchedCount++
    }
    if ($raw.ContainsKey('artifacts') -and $raw['artifacts'] -is [System.Collections.IList]) {
        foreach ($art in $raw['artifacts']) {
            if ($art -is [System.Collections.IDictionary] -and $art.ContainsKey('sha256') -and [string]$art['sha256'] -ceq $TestedArtifactSha256) {
                $matchedCount++
            }
        }
    }
    if ($matchedCount -eq 0 -or $SmokeCommandResult -cne 'PASS') {
        return [pscustomobject][ordered]@{
            status   = 'fail'
            verified = $false
            reason   = if ($matchedCount -eq 0) { 'SMOKE_VERIFY_SHA_MISMATCH' } else { 'SMOKE_VERIFY_FAILED' }
        }
    }
    return [pscustomobject][ordered]@{
        status               = 'pass'
        verified             = $true
        testedArtifactSha256 = $TestedArtifactSha256
        matchedArtifacts     = $matchedCount
    }
}

function Test-DfFourWayAcceptanceSplit {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][ValidateSet('TASK_ACCEPTED', 'MERGED', 'DELIVERED', 'CUSTOMER_ACCEPTED')][string]$Stage,
        [bool]$OwnerSigned = $false,
        [string]$SignerIdentity = '',
        [string]$ArtifactSha256 = '',
        [bool]$AutoTimerExpired = $false,
        [string]$IrreversibleAction = ''
    )

    $canonicalStage = $Stage.Trim().ToUpperInvariant()
    if (-not [string]::IsNullOrWhiteSpace($IrreversibleAction) -and $IrreversibleAction -notin @('push_main', 'release', 'client_egress')) {
        return [pscustomobject][ordered]@{ allowed = $false; stage = $canonicalStage; reason = 'UNKNOWN_IRREVERSIBLE_ACTION' }
    }
    $hasAttested = $OwnerSigned -and (-not [string]::IsNullOrWhiteSpace($SignerIdentity)) -and ($ArtifactSha256 -match '\A[0-9a-f]{64}\z')
    if ($IrreversibleAction -in @('push_main', 'release', 'client_egress') -and -not $hasAttested) {
        return [pscustomobject][ordered]@{ allowed = $false; stage = $canonicalStage; reason = 'OWNER_SIGNATURE_REQUIRED' }
    }
    if ($canonicalStage -ceq 'CUSTOMER_ACCEPTED' -and -not $hasAttested) {
        $why = if ($AutoTimerExpired) { 'TIMER_AUTO_ACCEPTANCE_FORBIDDEN' } else { 'OWNER_SIGNATURE_REQUIRED' }
        return [pscustomobject][ordered]@{ allowed = $false; stage = $canonicalStage; reason = $why }
    }
    return [pscustomobject][ordered]@{ allowed = $true; stage = $canonicalStage; reason = $null }
}

function Test-DfDecommissioningReadiness {
    <#
    .SYNOPSIS
    Verifies project decommissioning (RETIRED) checklist completion, Clean-Room verification, and backup archive readiness.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ProjectRoot,
        [string]$CleanRoomReportPath = '',
        [string]$BackupManifestPath = ''
    )

    $root = Assert-HandoverLocalPath -Path $ProjectRoot -MustExist $true
    if (-not [IO.Directory]::Exists($root)) { throw 'DECOMM_PROJECT_NOT_DIR' }

    $findings = [Collections.Generic.List[object]]::new()
    $uncheckedCount = 0

    $checklistPath = Join-Path $root 'RETIRED-CHECKLIST.md'
    if (-not [IO.File]::Exists($checklistPath)) {
        Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'DECOMM_CHECKLIST_MISSING' -Target 'RETIRED-CHECKLIST.md' -Message 'RETIRED-CHECKLIST.md is required before decommissioning.'
    } else {
        $chkRaw = [IO.File]::ReadAllText($checklistPath, $script:HandoverUtf8)
        $uncheckedMatches = [regex]::Matches($chkRaw, '(?m)^\s*-\s*\[\s\]')
        $uncheckedCount = $uncheckedMatches.Count
        if ($uncheckedCount -gt 0) {
            Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'DECOMM_UNCHECKED_ITEMS' -Target 'RETIRED-CHECKLIST.md' -Message "RETIRED-CHECKLIST.md still has $uncheckedCount unchecked item(s)."
        }
    }

    if (-not [string]::IsNullOrWhiteSpace($CleanRoomReportPath)) {
        $safeCr = Assert-HandoverLocalPath -Path $CleanRoomReportPath -MustExist $false
        if (-not [IO.File]::Exists($safeCr)) {
            Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'DECOMM_CLEANROOM_NOT_VERIFIED' -Target 'cleanroom' -Message 'Clean-room report file not found.'
        } else {
            try {
                $crObj = [IO.File]::ReadAllText($safeCr, $script:HandoverUtf8) | ConvertFrom-Json -AsHashtable
                if (-not $crObj -or [string]$crObj['status'] -cne 'pass') {
                    Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'DECOMM_CLEANROOM_NOT_VERIFIED' -Target 'cleanroom' -Message 'Clean-room handover verification did not pass.'
                }
            } catch {
                Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'DECOMM_CLEANROOM_NOT_VERIFIED' -Target 'cleanroom' -Message 'Clean-room report failed JSON parse.'
            }
        }
    }

    if (-not [string]::IsNullOrWhiteSpace($BackupManifestPath)) {
        $safeBak = Assert-HandoverLocalPath -Path $BackupManifestPath -MustExist $false
        if (-not [IO.File]::Exists($safeBak)) {
            Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'DECOMM_BACKUP_MISSING' -Target 'backup' -Message 'Backup manifest file not found.'
        } else {
            try {
                $bakObj = [IO.File]::ReadAllText($safeBak, $script:HandoverUtf8) | ConvertFrom-Json -AsHashtable
                $fileCnt = if ($bakObj -and $bakObj.ContainsKey('fileCount')) { [int]$bakObj['fileCount'] } else { 0 }
                if ($fileCnt -le 0) {
                    Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'DECOMM_BACKUP_MISSING' -Target 'backup' -Message 'Backup manifest records zero protected files.'
                }
            } catch {
                Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'DECOMM_BACKUP_MISSING' -Target 'backup' -Message 'Backup manifest failed JSON parse.'
            }
        }
    }

    $lcPath = Join-Path $root 'plan/lifecycle-state.json'
    if ([IO.File]::Exists($lcPath)) {
        try {
            $lcObj = [IO.File]::ReadAllText($lcPath, $script:HandoverUtf8) | ConvertFrom-Json -AsHashtable
            $state = [string]$lcObj['currentState']
            if ($state -cin @('IN_PROGRESS', 'IMPLEMENTING')) {
                Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'DECOMM_ACTIVE_LIFECYCLE_STATE' -Target 'plan/lifecycle-state.json' -Message "Project lifecycle state is still active ($state)."
            }
        } catch {
            Add-CleanRoomFinding -Findings $findings -Severity 'WARN' -Code 'DECOMM_LIFECYCLE_UNREADABLE' -Target 'plan/lifecycle-state.json' -Message 'Could not parse plan/lifecycle-state.json.'
        }
    }

    $errCount = @($findings | Where-Object { $_['severity'] -ceq 'ERROR' }).Count
    return [pscustomobject][ordered]@{
        schemaVersion        = 1
        status               = if ($errCount -eq 0) { 'pass' } else { 'fail' }
        readyForDecommission = ($errCount -eq 0)
        uncheckedItems       = $uncheckedCount
        errorCount           = $errCount
        findings             = @($findings)
    }
}

Export-ModuleMember -Function @(
    'Export-DfHandoverPack',
    'New-DfUatScript',
    'New-DfReleaseNotes',
    'Test-DfCleanRoomHandover',
    'Test-DfDeliveryClaimsGuard',
    'Get-HandoverFileSha256Hex',
    'Test-DfInstalledArtifactSmokeVerify',
    'Test-DfFourWayAcceptanceSplit',
    'Test-DfDecommissioningReadiness'
)
