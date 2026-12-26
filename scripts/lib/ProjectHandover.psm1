#Requires -Version 7.6
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

Import-Module (Join-Path $PSScriptRoot 'KbIndex.psm1') -Global -Force
Import-Module (Join-Path $PSScriptRoot 'DepsAudit.psm1') -Global -Force
Import-Module (Join-Path $PSScriptRoot 'SpecEngine.psm1') -Global -Force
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
    $current = [IO.Path]::GetPathRoot($resolved)
    foreach ($part in $resolved.Substring($current.Length).Split([IO.Path]::DirectorySeparatorChar)) {
        $current = [IO.Path]::Combine($current, $part)
        try {
            if ([IO.File]::GetAttributes($current) -band [IO.FileAttributes]::ReparsePoint) {
                throw 'KB2_INVALID_PATH'
            }
        } catch [IO.FileNotFoundException], [IO.DirectoryNotFoundException] {
            if ($MustExist) { throw 'KB2_PATH_NOT_FOUND' }
            break
        }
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

. (Join-Path $PSScriptRoot 'HandoverDocuments.ps1')
. (Join-Path $PSScriptRoot 'HandoverCleanRoom.ps1')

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
    if ($norm -match '^([^/]+/){1,3}package\.json$' -and $norm -notmatch '(^|/)(?:\.git|\.worktrees|node_modules|dist|build|\.index|\.venv|temp|tests?|fixtures|__pycache__)/') { return $true }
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
            $hdrTerminated = $false
            while (($b = $batch.outS.ReadByte()) -ge 0) {
                if ($b -eq 10) { $hdrTerminated = $true; break }
                $lb.Add([byte]$b)
            }
            if (-not $hdrTerminated) {
                throw "HANDOVER_GIT_STREAM_TRUNCATED:$rel"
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
            $trail = $batch.outS.ReadByte()
            if ($trail -eq -1) {
                throw "HANDOVER_GIT_STREAM_TRUNCATED:$rel"
            }
            if ($trail -ne 10) {
                throw "HANDOVER_GIT_STREAM_DESYNC:$rel"
            }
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
    $hdrTerminated = $false
    while (($b = $BatchReader.outS.ReadByte()) -ge 0) {
        if ($b -eq 10) { $hdrTerminated = $true; break }
        $lb.Add([byte]$b)
    }
    if (-not $hdrTerminated) {
        throw "HANDOVER_GIT_STREAM_TRUNCATED:$RelPath"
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
    if ($trail -eq -1) {
        throw "HANDOVER_GIT_STREAM_TRUNCATED:$RelPath"
    }
    if ($trail -ne 10) {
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

. (Join-Path $PSScriptRoot 'HandoverGuards.ps1')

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
