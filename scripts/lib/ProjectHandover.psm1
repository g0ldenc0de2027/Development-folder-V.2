#Requires -Version 7.6
Set-StrictMode -Version Latest

Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

Import-Module (Join-Path $PSScriptRoot 'KbIndex.psm1') -Force
Import-Module (Join-Path $PSScriptRoot 'DepsAudit.psm1') -Force
Import-Module (Join-Path $PSScriptRoot 'StudioSigning.psm1') -Global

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
    foreach ($a in (@('--no-pager', '--no-optional-locks', '-C', $WorkingDirectory) + $Arguments)) {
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

function Assert-HandoverNoSecrets {
    param(
        [Parameter(Mandatory)][string]$RelPath,
        [Parameter(Mandatory)][AllowEmptyCollection()][byte[]]$Bytes
    )

    if ($Bytes.Length -eq 0) { return }

    # Detect UTF-16LE / UTF-16BE (by BOM or alternating-NUL ASCII pattern) so secrets in UTF-16 text files are never skipped
    $text = $null
    $hasUtf16LeBom = ($Bytes.Length -ge 2 -and $Bytes[0] -eq 0xFF -and $Bytes[1] -eq 0xFE -and -not ($Bytes.Length -ge 4 -and $Bytes[2] -eq 0x00 -and $Bytes[3] -eq 0x00))
    $hasUtf16BeBom = ($Bytes.Length -ge 2 -and $Bytes[0] -eq 0xFE -and $Bytes[1] -eq 0xFF)
    if ($hasUtf16LeBom) {
        $text = [Text.Encoding]::Unicode.GetString($Bytes, 2, $Bytes.Length - 2)
    } elseif ($hasUtf16BeBom) {
        $text = [Text.Encoding]::BigEndianUnicode.GetString($Bytes, 2, $Bytes.Length - 2)
    } elseif ([Array]::IndexOf($Bytes, [byte]0) -ge 0) {
        if ($Bytes.Length -ge 4 -and ($Bytes.Length % 2) -eq 0) {
            $sample = [Math]::Min($Bytes.Length, 256)
            $evenNull = 0; $oddNull = 0; $pairs = 0
            for ($i = 0; $i -lt ($sample - 1); $i += 2) {
                $pairs++
                if ($Bytes[$i] -eq 0) { $evenNull++ }
                if ($Bytes[$i + 1] -eq 0) { $oddNull++ }
            }
            if ($pairs -gt 0 -and $oddNull -ge [Math]::Ceiling($pairs * 0.7) -and $evenNull -le 1) {
                $text = [Text.Encoding]::Unicode.GetString($Bytes)
            } elseif ($pairs -gt 0 -and $evenNull -ge [Math]::Ceiling($pairs * 0.7) -and $oddNull -le 1) {
                $text = [Text.Encoding]::BigEndianUnicode.GetString($Bytes)
            } else {
                return
            }
        } else {
            return
        }
    } else {
        try {
            $text = $script:HandoverUtf8.GetString($Bytes)
        } catch {
            # Non-UTF-8 text files (e.g. Latin-1 / Windows-1251 comments) must still be scanned lossily
            $text = $script:HandoverUtf8Lossy.GetString($Bytes)
        }
    }

    foreach ($pat in $script:HandoverSecretPatterns) {
        if ($text -cmatch $pat) {
            throw "HANDOVER_SECRET_DETECTED:$RelPath"
        }
    }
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
            $pendingTags = [Collections.Generic.List[string]]::new()
            $current = $null
            foreach ($raw in $lines) {
                $t = $raw.Trim()
                if ([string]::IsNullOrWhiteSpace($t) -or $t.StartsWith('#')) { continue }
                if ($t.StartsWith('@')) {
                    foreach ($tagTok in ($t -split '\s+')) {
                        if ($tagTok.StartsWith('@')) { $pendingTags.Add($tagTok.Substring(1)) }
                    }
                    continue
                }
                if ($t -match '^(?:Scenario Outline|Scenario)\s*:\s*(.+)$') {
                    if ($null -ne $current) { $scenarios.Add($current) }
                    $title = $Matches[1].Trim()
                    $reqRef = ''
                    foreach ($tg in $pendingTags) {
                        if ($tg -match '^((?:FR|NFR|SR|DR|IR|UI)-\d{3,4})$') {
                            $reqRef = $Matches[1].ToUpperInvariant()
                            break
                        }
                    }
                    if ([string]::IsNullOrWhiteSpace($reqRef) -and $title -match '\b((?:FR|NFR|SR|DR|IR|UI)-\d{3,4})\b') {
                        $reqRef = $Matches[1].ToUpperInvariant()
                    }
                    if (-not [string]::IsNullOrWhiteSpace($reqRef) -and $reqSet.Add($reqRef)) {
                        $reqIds.Add($reqRef)
                    }
                    $current = [ordered]@{
                        id       = ''
                        reqId    = if ($reqRef) { $reqRef } else { 'GENERAL' }
                        source   = $ff.Name
                        title    = $title
                        tags     = @($pendingTags)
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
                    source   = 'spec/spec.md'
                    title    = "Verify requirement $rid"
                    tags     = @($rid)
                    steps    = [Collections.Generic.List[string]]::new([string[]]@("Given a clean deployment of $projName", "When exercising $rid ($desc)", "Then requirement $rid passes without P0/P1 defects"))
                    expected = "Requirement $rid passes without P0/P1 defects"
                })
            }
        } else {
            $scenarios.Add([ordered]@{
                id       = ''
                reqId    = 'SMOKE-001'
                source   = 'baseline'
                title    = 'Verify clean-room build and healthcheck'
                tags     = @('smoke')
                steps    = [Collections.Generic.List[string]]::new([string[]]@("Given $projName is extracted from the handover archive", 'When installation and smoke checks execute', 'Then the application starts and passes baseline verification'))
                expected = 'Application starts cleanly and passes smoke checks'
            })
        }
    }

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
    $uatLines.Add("- **Gate:** $($bt)G6 (Client Acceptance & Sign-Off)$($bt)")
    $uatLines.Add("- **Requirements Covered:** $($reqIds.Count)")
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
    $actLines.Add("# Client Acceptance Act (Gate G6): $projName")
    $actLines.Add('')
    $actLines.Add('- **Verification Policy:** Complete every row during UAT. Any `FAIL` with severity `P0` or `P1` blocks sign-off until remediated.')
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
        [string]$Version = 'Unreleased',
        [string]$SinceTag,
        [AllowEmptyCollection()][string[]]$CommitMessages = @(),
        [ValidateRange(1, 500)][int]$MaxCommits = 100,
        [string]$OutPath
    )

    $srcRoot = Assert-HandoverLocalPath -Path $ProjectRoot -MustExist $true
    if (-not [IO.Directory]::Exists($srcRoot)) { throw 'HANDOVER_SOURCE_NOT_DIR' }
    $projName = Resolve-HandoverProjectName -ProjectRoot $srcRoot

    $msgs = [Collections.Generic.List[string]]::new()
    if ($null -ne $CommitMessages -and @($CommitMessages).Count -gt 0) {
        foreach ($cm in $CommitMessages) {
            if (-not [string]::IsNullOrWhiteSpace($cm)) { $msgs.Add($cm.Trim()) }
        }
    } else {
        $gitArgs = @('log', '-n', ([string]$MaxCommits), '--pretty=format:%s')
        if (-not [string]::IsNullOrWhiteSpace($SinceTag)) {
            $gitArgs = @('log', "$SinceTag..HEAD", '-n', ([string]$MaxCommits), '--pretty=format:%s')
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

function Test-DfCleanRoomHandover {
    <#
    .SYNOPSIS
    Clean-room ("deploy without us") verification for a client handover ZIP archive.
    Validates ZipSlip safety, excluded internal/secret files, MANIFEST.sha256 parity, SBOM, UAT, runbooks, host path leaks, and ECDSA signature.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ArchivePath,
        [string]$PublicKeyPath,
        [ValidateSet('CodeTransfer', 'SaaS')][string]$DeliveryMode = 'CodeTransfer',
        [switch]$RequireSbom,
        [switch]$RequireUat,
        [switch]$RequireRunbooks
    )

    $resolvedArchive = Assert-HandoverLocalPath -Path $ArchivePath -MustExist $true
    if (-not [IO.File]::Exists($resolvedArchive) -or [IO.Path]::GetExtension($resolvedArchive) -ine '.zip') {
        throw 'HANDOVER_ARCHIVE_NOT_FOUND'
    }
    $resolvedPubKey = $null
    if (-not [string]::IsNullOrWhiteSpace($PublicKeyPath)) {
        $resolvedPubKey = Assert-HandoverLocalPath -Path $PublicKeyPath -MustExist $true
    }

    $archiveBytes = [IO.File]::ReadAllBytes($resolvedArchive)
    $archiveSha256 = Get-HandoverSha256Hex -Bytes $archiveBytes

    $findings = [Collections.Generic.List[hashtable]]::new()
    $verifiedCount = 0
    $sigVerified = $false
    $presentGenerated = [Collections.Generic.List[string]]::new()
    $hasSbom = $false
    $hasUat = $false
    $hasRelNotes = $false
    $hasRetired = $false
    $hasReadme = $false

    $extractDir = Join-Path ([IO.Path]::GetTempPath()) ('df-cleanroom-' + [guid]::NewGuid().ToString('N'))
    $extractNorm = [IO.Path]::GetFullPath($extractDir).TrimEnd([IO.Path]::DirectorySeparatorChar) + [IO.Path]::DirectorySeparatorChar
    [void][IO.Directory]::CreateDirectory($extractDir)

    try {
        $extractedPayloads = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)

        $zip = [IO.Compression.ZipFile]::OpenRead($resolvedArchive)
        try {
            foreach ($entry in $zip.Entries) {
                $rawName = [string]$entry.FullName
                if ([string]::IsNullOrWhiteSpace($rawName)) { continue }
                if ($rawName.EndsWith('/') -or $rawName.EndsWith('\')) { continue }

                $isTraversal = ($rawName -match '(^|[\\/])\.\.([\\/]|$)') -or
                               $rawName.StartsWith('/') -or
                               $rawName.StartsWith('\') -or
                               ($rawName -match '^[A-Za-z]:')
                $norm = ($rawName.Replace('\', '/')).TrimStart('/')

                if ($isTraversal) {
                    Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_ZIP_SLIP' -Target $rawName -Message 'Archive entry attempts path traversal or rooted extraction.'
                    continue
                }

                $destPath = [IO.Path]::GetFullPath((Join-Path $extractDir ($norm.Replace('/', [IO.Path]::DirectorySeparatorChar))))
                if (-not $destPath.StartsWith($extractNorm, [StringComparison]::OrdinalIgnoreCase)) {
                    Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_ZIP_SLIP' -Target $rawName -Message 'Archive entry escapes clean-room root.'
                    continue
                }

                if (-not $script:GeneratedHandoverFiles.Contains($norm) -and (Test-HandoverExcludedPath -RelPath $norm)) {
                    Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_FORBIDDEN_FILE_LEAK' -Target $norm -Message 'Archive contains an excluded internal studio, VCS, key, or env file.'
                }

                $parent = Split-Path -Parent $destPath
                if (-not [string]::IsNullOrWhiteSpace($parent) -and -not [IO.Directory]::Exists($parent)) {
                    [void][IO.Directory]::CreateDirectory($parent)
                }
                $es = $entry.Open()
                $fsOut = [IO.File]::Create($destPath)
                try {
                    $es.CopyTo($fsOut)
                } finally {
                    $fsOut.Dispose()
                    $es.Dispose()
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
                if ($relPath -match '(^|/)\.\.(/|$)' -or $relPath.StartsWith('/') -or $relPath -match '^[A-Za-z]:') {
                    Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_ZIP_SLIP' -Target $relPath -Message 'Manifest lists unsafe relative path.'
                    continue
                }
                $manifestMap[$relPath] = $expHash
                $candPath = [IO.Path]::GetFullPath((Join-Path $extractDir ($relPath.Replace('/', [IO.Path]::DirectorySeparatorChar))))
                if (-not $candPath.StartsWith($extractNorm, [StringComparison]::OrdinalIgnoreCase) -or -not [IO.File]::Exists($candPath)) {
                    Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_MANIFEST_MISSING_FILE' -Target $relPath -Message 'File listed in MANIFEST.sha256 is missing from archive.'
                    continue
                }
                $gotHash = Get-HandoverSha256Hex -Bytes ([IO.File]::ReadAllBytes($candPath))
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
                    Assert-HandoverNoSecrets -RelPath $pRel -Bytes ([IO.File]::ReadAllBytes($candPath))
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
                if (-not $sbomObj -or [string]$sbomObj['bomFormat'] -cne 'CycloneDX') {
                    Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_INVALID_SBOM' -Target 'sbom.cdx.json' -Message 'sbom.cdx.json is not valid CycloneDX format.'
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

        $sigSidecar = "$resolvedArchive.sig.json"
        if (-not [string]::IsNullOrWhiteSpace($resolvedPubKey) -or [IO.File]::Exists($sigSidecar)) {
            if (-not [IO.File]::Exists($sigSidecar)) {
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
                    $sigCheck = Test-DfArtifactSignature @sigArgs
                    $sigVerified = ($sigCheck.status -ceq 'pass')
                } catch {
                    Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_SIGNATURE_INVALID' -Target ([IO.Path]::GetFileName($sigSidecar)) -Message ([string]$_.Exception.Message)
                }
            }
        }
    } finally {
        if ([IO.Directory]::Exists($extractDir)) {
            Remove-Item -LiteralPath $extractDir -Recurse -Force -ErrorAction SilentlyContinue
        }
    }

    $errorCount = @($findings | Where-Object { $_['severity'] -ceq 'ERROR' }).Count
    $warningCount = @($findings | Where-Object { $_['severity'] -ceq 'WARN' }).Count
    $status = if ($errorCount -eq 0) { 'pass' } else { 'fail' }

    return [pscustomobject][ordered]@{
        status              = $status
        archiveFile         = [IO.Path]::GetFileName($resolvedArchive)
        archiveSha256       = $archiveSha256
        deliveryMode        = $DeliveryMode
        verifiedFiles       = $verifiedCount
        generatedFiles      = @($presentGenerated | Sort-Object -Unique)
        signatureVerified   = $sigVerified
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
        [bool]$IncludeRetiredChecklist = $false
    )

    $bt = '`'
    $profArr = @($Profiles | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
    $profLabel = if ($profArr.Count -gt 0) { ($profArr | ForEach-Object { $bt + $_ + $bt }) -join ', ' } else { 'none' }
    $idLabel = if (-not [string]::IsNullOrWhiteSpace($ProjectId)) { $bt + $ProjectId + $bt } else { 'n/a' }
    $clientLabel = if (-not [string]::IsNullOrWhiteSpace($ClientName)) { $ClientName } else { 'n/a' }
    $tierLabel = if (-not [string]::IsNullOrWhiteSpace($Tier)) { $bt + $Tier + $bt } else { 'n/a' }
    $ndaLabel = if (-not [string]::IsNullOrWhiteSpace($NdaLevel)) { $bt + $NdaLevel + $bt } else { 'n/a' }

    $lines = [Collections.Generic.List[string]]::new()
    $lines.Add("# Client Handover Dossier: $ProjectName")
    $lines.Add('')
    $lines.Add("- **Project ID:** $idLabel")
    $lines.Add("- **Client:** $clientLabel")
    $lines.Add("- **Quality Tier:** $tierLabel")
    $lines.Add("- **NDA Class:** $ndaLabel")
    $lines.Add("- **Delivery Mode:** $($bt)$DeliveryMode$($bt)")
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

    if ($IncludeRetiredChecklist) {
        $lines.Add('')
        $lines.Add('## Decommissioning (RETIRED) Checklist')
        $lines.Add('')
        $lines.Add('- Refer to ' + $bt + 'RETIRED-CHECKLIST.md' + $bt + ' for end-of-life data export, cold archive checksums, credential revocation, and DNS teardown.')
    }

    return (($lines -join "`n") + "`n")
}

function Export-DfHandoverPack {
    <#
    .SYNOPSIS
    Exports a sanitized client handover ZIP archive, dossier, optional UAT/Release Notes/RETIRED checklist, clean-room audit, and deterministic SHA-256 manifests.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ProjectRoot,
        [Parameter(Mandatory)][string]$OutDir,
        [ValidateRange(1, 1073741824)][int]$MaxFileBytes = 10485760,
        [string]$SigningKeyPath,
        [string]$Signer = 'operator',
        [ValidateSet('CodeTransfer', 'SaaS')][string]$DeliveryMode = 'CodeTransfer',
        [switch]$IncludeUat,
        [switch]$IncludeReleaseNotes,
        [switch]$IncludeRetiredChecklist,
        [switch]$CleanRoomVerify,
        [switch]$ClientContour,
        [switch]$SkipSbom,
        [switch]$DryRun
    )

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

    $etalonData = $null
    $etalonPath = Join-Path $srcRoot '.etalon.json'
    if ([IO.File]::Exists($etalonPath)) {
        try {
            $etalonData = [IO.File]::ReadAllText($etalonPath, $script:HandoverUtf8) | ConvertFrom-Json -AsHashtable
        } catch {
            $etalonData = $null
        }
    }

    $safeName = Resolve-HandoverProjectName -ProjectRoot $srcRoot
    $projectId = if ($etalonData -and $etalonData.ContainsKey('projectId')) { [string]$etalonData['projectId'] } else { '' }
    $clientName = if ($etalonData -and $etalonData.ContainsKey('clientName')) { [string]$etalonData['clientName'] } else { '' }
    $tier = if ($etalonData -and $etalonData.ContainsKey('tier')) { [string]$etalonData['tier'] } else { '' }
    $ndaLevel = if ($etalonData -and $etalonData.ContainsKey('ndaLevel')) { [string]$etalonData['ndaLevel'] } else { '' }
    $profiles = if ($etalonData -and $etalonData.ContainsKey('profiles')) { @($etalonData['profiles'] | ForEach-Object { [string]$_ }) } else { @() }
    $isClientContour = [bool]$ClientContour -or ($etalonData -and $etalonData.ContainsKey('clientContour') -and [bool]$etalonData['clientContour']) -or [IO.File]::Exists((Join-Path $srcRoot 'client/SOW.md'))
    $hasMise = [IO.File]::Exists((Join-Path $srcRoot 'mise.toml'))

    $allFiles = @(Get-ChildItem -LiteralPath $srcRoot -Recurse -File -Force)
    $entries = [Collections.Generic.List[object]]::new()
    $excludedCount = 0
    [long]$totalBytes = 0

    foreach ($f in $allFiles) {
        if (($f.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
            $excludedCount++
            continue
        }
        $rel = [IO.Path]::GetRelativePath($srcRoot, $f.FullName).Replace('\', '/')
        if (Test-HandoverExcludedPath -RelPath $rel) {
            $excludedCount++
            continue
        }

        if ($f.Length -gt $MaxFileBytes) {
            throw "HANDOVER_FILE_TOO_LARGE:$rel"
        }
        $fileBytes = [IO.File]::ReadAllBytes($f.FullName)
        if ($fileBytes.Length -gt $MaxFileBytes) {
            throw "HANDOVER_FILE_TOO_LARGE:$rel"
        }
        Assert-HandoverNoSecrets -RelPath $rel -Bytes $fileBytes

        $sha = Get-HandoverSha256Hex -Bytes $fileBytes
        $totalBytes += $fileBytes.LongLength
        $entries.Add([ordered]@{
            rel      = $rel
            fullPath = $f.FullName
            sha256   = $sha
            bytes    = $fileBytes.LongLength
        })
    }

    $sorted = @($entries | Sort-Object -Property { $_['rel'] })
    $dossierText = New-HandoverDossierMarkdown `
        -ProjectName $safeName `
        -ProjectId $projectId `
        -ClientName $clientName `
        -Tier $tier `
        -NdaLevel $ndaLevel `
        -DeliveryMode $DeliveryMode `
        -Profiles $profiles `
        -HasMise $hasMise `
        -FileCount $sorted.Count `
        -TotalBytes $totalBytes `
        -IncludeUat ([bool]$IncludeUat) `
        -IncludeReleaseNotes ([bool]$IncludeReleaseNotes) `
        -IncludeRetiredChecklist ([bool]$IncludeRetiredChecklist)

    $manifestLines = [Collections.Generic.List[string]]::new()
    foreach ($item in $sorted) {
        $manifestLines.Add("$($item['sha256'])  $($item['rel'])")
    }
    $manifestText = if ($manifestLines.Count -gt 0) { ($manifestLines -join "`n") + "`n" } else { '' }

    $uatFiles = @()
    $uatRes = $null
    if ($IncludeUat) {
        $uatRes = New-DfUatScript -ProjectRoot $srcRoot -ProjectName $safeName
        $uatFiles = @('UAT-SCRIPT.md', 'ACCEPTANCE-ACT.md')
    }

    $releaseNotesFile = $null
    $relRes = $null
    if ($IncludeReleaseNotes) {
        $relRes = New-DfReleaseNotes -ProjectRoot $srcRoot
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
        $sbomRes = New-DfSbom -ProjectRoot $srcRoot
        $sbomJsonText = (($sbomRes.sbom | ConvertTo-Json -Depth 12) -replace "`r`n", "`n").TrimEnd() + "`n"
        $sbomBytes = $script:HandoverUtf8.GetBytes($sbomJsonText)
        $sbomSha256 = $sbomRes.sbomSha256
        $sbomComponentCount = $sbomRes.componentCount
        $sbomFile = 'sbom.cdx.json'
    }
    $exportedRecords = @($sorted | ForEach-Object {
        [ordered]@{
            path   = $_['rel']
            sha256 = $_['sha256']
            bytes  = $_['bytes']
        }
    })

    $cleanRoomResult = $null
    if (-not $DryRun) {
        if (-not [IO.Directory]::Exists($destDir)) {
            [void][IO.Directory]::CreateDirectory($destDir)
        }

        $dossierOutPath = Join-Path $destDir 'HANDOVER-DOSSIER.md'
        $shaListOutPath = Join-Path $destDir 'MANIFEST.sha256'
        $zipOutPath = Join-Path $destDir $archiveFileName
        $jsonOutPath = Join-Path $destDir 'HANDOVER-MANIFEST.json'

        $dossierBytes = $script:HandoverUtf8.GetBytes($dossierText)
        $shaListBytes = $script:HandoverUtf8.GetBytes($manifestText)
        [IO.File]::WriteAllBytes($dossierOutPath, $dossierBytes)
        [IO.File]::WriteAllBytes($shaListOutPath, $shaListBytes)
        if ($null -ne $sbomBytes) {
            [IO.File]::WriteAllBytes((Join-Path $destDir $sbomFile), $sbomBytes)
        }

        $metaEntries = [Collections.Generic.List[hashtable]]::new()
        $metaEntries.Add(@{ name = 'HANDOVER-DOSSIER.md'; bytes = $dossierBytes })
        $metaEntries.Add(@{ name = 'MANIFEST.sha256'; bytes = $shaListBytes })
        if ($null -ne $sbomBytes) {
            $metaEntries.Add(@{ name = $sbomFile; bytes = $sbomBytes })
        }
        if ($null -ne $uatRes) {
            $uatBytes = $script:HandoverUtf8.GetBytes($uatRes.uatMarkdown)
            $actBytes = $script:HandoverUtf8.GetBytes($uatRes.acceptanceActMarkdown)
            [IO.File]::WriteAllBytes((Join-Path $destDir 'UAT-SCRIPT.md'), $uatBytes)
            [IO.File]::WriteAllBytes((Join-Path $destDir 'ACCEPTANCE-ACT.md'), $actBytes)
            $metaEntries.Add(@{ name = 'UAT-SCRIPT.md'; bytes = $uatBytes })
            $metaEntries.Add(@{ name = 'ACCEPTANCE-ACT.md'; bytes = $actBytes })
        }
        if ($null -ne $relRes) {
            $relBytes = $script:HandoverUtf8.GetBytes($relRes.markdown)
            [IO.File]::WriteAllBytes((Join-Path $destDir 'RELEASE-NOTES.md'), $relBytes)
            $metaEntries.Add(@{ name = 'RELEASE-NOTES.md'; bytes = $relBytes })
        }
        if (-not [string]::IsNullOrWhiteSpace($retiredMd)) {
            $retBytes = $script:HandoverUtf8.GetBytes($retiredMd)
            [IO.File]::WriteAllBytes((Join-Path $destDir 'RETIRED-CHECKLIST.md'), $retBytes)
            $metaEntries.Add(@{ name = 'RETIRED-CHECKLIST.md'; bytes = $retBytes })
        }

        $fs = [IO.File]::Open($zipOutPath, [IO.FileMode]::CreateNew, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
        try {
            $zip = [IO.Compression.ZipArchive]::new($fs, [IO.Compression.ZipArchiveMode]::Create, $false, $script:HandoverZipUtf8)
            try {
                foreach ($item in $sorted) {
                    $diskBytes = [IO.File]::ReadAllBytes($item['fullPath'])
                    if ($diskBytes.LongLength -gt $MaxFileBytes -or (Get-HandoverSha256Hex -Bytes $diskBytes) -cne $item['sha256']) {
                        throw "HANDOVER_TOCTOU_MODIFIED:$($item['rel'])"
                    }
                    $entry = $zip.CreateEntry($item['rel'], [IO.Compression.CompressionLevel]::Optimal)
                    $es = $entry.Open()
                    try {
                        $es.Write($diskBytes, 0, $diskBytes.Length)
                    } finally {
                        $es.Dispose()
                    }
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
            $fs.Dispose()
        }

        $archiveSha256 = Get-HandoverSha256Hex -Bytes ([IO.File]::ReadAllBytes($zipOutPath))
        $signatureFile = $null
        $keyFingerprint = $null
        if (-not [string]::IsNullOrWhiteSpace($SigningKeyPath)) {
            $sigRes = New-DfArtifactSignature -ArtifactPath $zipOutPath -PrivateKeyPath $SigningKeyPath -Signer $Signer
            $signatureFile = [IO.Path]::GetFileName($sigRes.signaturePath)
            $keyFingerprint = $sigRes.keyFingerprintSha256
        }

        if ($CleanRoomVerify) {
            $cleanRoomResult = Test-DfCleanRoomHandover `
                -ArchivePath $zipOutPath `
                -DeliveryMode $DeliveryMode `
                -RequireSbom:(-not $SkipSbom) `
                -RequireUat:([bool]$IncludeUat)
            if ($cleanRoomResult.status -cne 'pass') {
                throw 'HANDOVER_CLEANROOM_FAILED'
            }
        }

        $g9ReleaseAuthFile = $null
        $g10AcceptanceActFile = $null
        if ($isClientContour) {
            $g9ReleaseAuthFile = 'G9-RELEASE-AUTH.md'
            $g10AcceptanceActFile = 'G10-ACCEPTANCE-ACT.md'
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
            [IO.File]::WriteAllBytes((Join-Path $destDir $g9ReleaseAuthFile), $script:HandoverUtf8.GetBytes($g9Md + "`n"))
            [IO.File]::WriteAllBytes((Join-Path $destDir $g10AcceptanceActFile), $script:HandoverUtf8.GetBytes($g10Md + "`n"))
        }

        $gateSeparation = [ordered]@{
            g7Merge                = 'Code integration onto base branch only'
            g9ReleaseAuthorization = 'Release Authorization (internal verification gate)'
            g10CustomerAcceptance  = 'Customer Acceptance Act (bound to exact archiveSha256)'
            distinctGates          = $true
        }

        $manifestObj = [ordered]@{
            schemaVersion        = 1
            projectName          = $safeName
            projectId            = $projectId
            clientName           = $clientName
            clientContour        = $isClientContour
            tier                 = $tier
            ndaLevel             = $ndaLevel
            deliveryMode         = $DeliveryMode
            gateSeparation       = $gateSeparation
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
            signatureFile        = $signatureFile
            keyFingerprintSha256 = $keyFingerprint
            archiveFile          = $archiveFileName
            archiveSha256        = $archiveSha256
            files                = $exportedRecords
        }
        $manifestJson = (($manifestObj | ConvertTo-Json -Depth 10) -replace "`r`n", "`n") + "`n"
        [IO.File]::WriteAllBytes($jsonOutPath, $script:HandoverUtf8.GetBytes($manifestJson))
    } else {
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
        if (-not [string]::IsNullOrWhiteSpace($SigningKeyPath)) {
            $null = Assert-HandoverLocalPath -Path $SigningKeyPath -MustExist $true
            $signatureFile = "$archiveFileName.sig.json"
        }
    }

    return [pscustomobject][ordered]@{
        status               = if ($DryRun) { 'dry_run' } else { 'exported' }
        projectRoot          = $srcRoot
        outDir               = $destDir
        projectName          = $safeName
        clientContour        = $isClientContour
        deliveryMode         = $DeliveryMode
        gateSeparation       = $gateSeparation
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
        signatureFile        = $signatureFile
        keyFingerprintSha256 = $keyFingerprint
        archiveFile          = $archiveFileName
        archiveSha256        = $archiveSha256
        files                = $exportedRecords
    }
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

function Test-DfDeliveryClaimsGuard {
    <#
    .SYNOPSIS
    Verifies delivery claims against exact commit and package digests, required checks, and artifact-bound waivers.
    .DESCRIPTION
    Strict and ClientContour require integer schemaVersion 2. Required checks report their tested commit in commitSha.
    ArchivePath, when supplied, binds the package digest to the archive on disk.
    #>
    [CmdletBinding()]
    param(
        [object]$SchemaVersion,
        [object]$ExpectedCommitSha,
        [object]$ReportedCommitSha,
        [object]$TestedPackageSha256,
        [object]$ArtifactPackageSha256,
        [string]$ArchivePath,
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
    if ($PSBoundParameters.ContainsKey('ArchivePath')) {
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
            }
        } catch {
            Add-ClaimError 'CLAIMS_ARCHIVE_UNREADABLE' 'archiveSha256' 'The archive could not be read for digest verification.'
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

    $requiredIds = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    $reportedIds = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    if (-not $RequiredCheckIds) {
        Add-ClaimError 'CLAIMS_REQUIRED_CHECK_IDS' 'requiredCheckIds' 'A nonempty list of required check IDs is mandatory.'
    }
    foreach ($id in $RequiredCheckIds) {
        if ($id -isnot [string] -or [string]::IsNullOrWhiteSpace($id)) {
            Add-ClaimError 'CLAIMS_REQUIRED_CHECK_IDS' 'requiredCheckIds' 'Each required check ID must be a nonempty string.'
        } else {
            [void]$requiredIds.Add($id)
        }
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

    return [pscustomobject][ordered]@{
        schemaVersion  = 1
        controlId      = 'ADR-04'
        status         = if ($findings.Count -eq 0) { 'pass' } else { 'fail' }
        verified       = ($findings.Count -eq 0)
        clientContour  = [bool]$ClientContour
        gateSeparation = [ordered]@{
            g7Merge                = $g7Confirmed
            g9ReleaseAuthorization = $g9Confirmed
            g10CustomerAcceptance  = $g10Confirmed
            distinctGates          = $true
        }
        errorCount     = $findings.Count
        findings       = $findings.ToArray()
    }
}


Export-ModuleMember -Function @('Export-DfHandoverPack', 'New-DfUatScript', 'New-DfReleaseNotes', 'Test-DfCleanRoomHandover', 'Test-DfDeliveryClaimsGuard')
