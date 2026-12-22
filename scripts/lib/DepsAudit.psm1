#Requires -Version 7.6
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

Import-Module (Join-Path $PSScriptRoot 'KbIndex.psm1') -Global -Force
. (Join-Path $PSScriptRoot 'DepsVulnScanner.ps1')

$script:DepsUtf8 = [Text.UTF8Encoding]::new($false, $true)

function Add-DepsFinding {
    param(
        [Parameter(Mandatory)][AllowEmptyCollection()][Collections.Generic.List[object]]$Findings,
        [Parameter(Mandatory)][ValidateSet('error', 'warning', 'info')][string]$Severity,
        [Parameter(Mandatory)][string]$Code,
        [Parameter(Mandatory)][string]$Stack,
        [Parameter(Mandatory)][string]$File,
        [Parameter(Mandatory)][string]$Message
    )
    $Findings.Add([ordered]@{
        severity = $Severity
        code     = $Code
        stack    = $Stack
        file     = $File
        message  = $Message
    })
}

function Read-DepsJsonObject {
    param([string]$Path, [string]$ErrorCode)

    try {
        $text = [IO.File]::ReadAllText($Path, $script:DepsUtf8)
        $document = [System.Text.Json.JsonDocument]::Parse($text)
        try {
            $json = $text | ConvertFrom-Json -AsHashtable -DateKind String -NoEnumerate -ErrorAction Stop
        } finally {
            $document.Dispose()
        }
        if ($json -is [Collections.IDictionary]) { return $json }
    } catch {
        throw $ErrorCode
    }
    throw $ErrorCode
}

function Read-DepsNpmManifest {
    param([string]$Path)

    $code = 'DEPS_TS_INVALID_PACKAGE_JSON'
    $manifest = Read-DepsJsonObject $Path $code
    foreach ($section in @('dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies')) {
        if (-not $manifest.Contains($section)) { continue }
        if ($manifest[$section] -isnot [Collections.IDictionary]) { throw $code }
        foreach ($entry in $manifest[$section].GetEnumerator()) {
            if ([string]::IsNullOrWhiteSpace($entry.Key) -or $entry.Value -isnot [string]) { throw $code }
        }
    }
    return $manifest
}

function Find-DepsNpmManifests {
    param([Parameter(Mandatory)][string]$Root)

    $skipDirs = [System.Collections.Generic.HashSet[string]]::new(
        [string[]]@('.git', '.worktrees', 'node_modules', 'dist', 'build', '.index', '.venv', 'temp', 'tests', 'test', 'fixtures', '__pycache__'),
        [System.StringComparer]::OrdinalIgnoreCase
    )
    $found = [Collections.Generic.List[object]]::new()
    $stack = [Collections.Generic.Stack[object]]::new()
    $stack.Push([pscustomobject]@{ Dir = [IO.DirectoryInfo]::new($Root); Depth = 0 })

    while ($stack.Count -gt 0) {
        $item = $stack.Pop()
        $dir = $item.Dir
        $depth = [int]$item.Depth
        $pkgFile = Join-Path $dir.FullName 'package.json'
        if ([IO.File]::Exists($pkgFile)) {
            $rel = [IO.Path]::GetRelativePath($Root, $pkgFile).Replace('\', '/')
            $relDir = Split-Path -Parent $rel
            if ($relDir -eq '.' -or [string]::IsNullOrWhiteSpace($relDir)) { $relDir = '' } else { $relDir = $relDir.Replace('\', '/') }
            $found.Add([pscustomobject]@{
                FullPath = $pkgFile
                RelPath  = $rel
                DirFull  = $dir.FullName
                RelDir   = $relDir
            })
        }
        if ($depth -ge 3) { continue }
        foreach ($sub in $dir.GetDirectories()) {
            if (($sub.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { continue }
            if ($skipDirs.Contains($sub.Name)) { continue }
            $stack.Push([pscustomobject]@{ Dir = $sub; Depth = ($depth + 1) })
        }
    }

    return @($found | Sort-Object RelPath)
}

function Get-DepsLockInventory {
    param([string]$Root, [string[]]$Stacks)

    $entries = [Collections.Generic.List[object]]::new()
    $sources = [Collections.Generic.List[string]]::new()
    $covered = [Collections.Generic.List[string]]::new()
    $errors = [Collections.Generic.List[object]]::new()

    if ('ts-web' -in $Stacks) {
        $npmManifests = @(Find-DepsNpmManifests -Root $Root)
        $completeNpmCount = 0
        $lockedNpmCount = 0
        foreach ($m in $npmManifests) {
            $npmPath = Join-Path $m.DirFull 'package-lock.json'
            $pnpmPath = Join-Path $m.DirFull 'pnpm-lock.yaml'
            $npmLockRel = if ([string]::IsNullOrWhiteSpace($m.RelDir)) { 'package-lock.json' } else { "$($m.RelDir)/package-lock.json" }
            $pnpmLockRel = if ([string]::IsNullOrWhiteSpace($m.RelDir)) { 'pnpm-lock.yaml' } else { "$($m.RelDir)/pnpm-lock.yaml" }

            if ([IO.File]::Exists($npmPath)) {
                $lockedNpmCount++
                $sources.Add($npmLockRel)
                try {
                    $lock = Read-DepsJsonObject $npmPath 'DEPS_NPM_LOCK_INVALID'
                    if ($lock['lockfileVersion'] -in @(2, 3)) {
                        $packages = $lock['packages']
                        if ($packages -isnot [Collections.IDictionary] -or $packages[''] -isnot [Collections.IDictionary]) {
                            throw 'DEPS_NPM_LOCK_INVALID'
                        }
                        $complete = $true
                        $manifest = Read-DepsNpmManifest $m.FullPath
                        $rootPackage = $packages['']
                        foreach ($section in @('dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies')) {
                            $declared = $manifest[$section]
                            $locked = $rootPackage[$section]
                            if ($null -eq $declared -and $null -eq $locked) { continue }
                            if ($declared -isnot [Collections.IDictionary] -or $locked -isnot [Collections.IDictionary] -or
                                $declared.Count -ne $locked.Count) {
                                $complete = $false
                                continue
                            }
                            foreach ($dep in $declared.Keys) {
                                if ($locked[$dep] -cne $declared[$dep] -or
                                    $packages["node_modules/$dep"] -isnot [Collections.IDictionary]) { $complete = $false }
                            }
                        }
                        foreach ($item in $packages.GetEnumerator()) {
                            if ($item.Key -notmatch '(?:^|/)node_modules/((?:@[^/]+/)?[^/]+)$') { continue }
                            $name = $Matches[1]
                            $data = $item.Value
                            if ($data -isnot [Collections.IDictionary]) { throw 'DEPS_NPM_LOCK_INVALID' }
                            if ($data['link'] -eq $true) { $complete = $false; continue }
                            if ($data['version'] -isnot [string] -or $data['version'] -notmatch '^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?$') {
                                $complete = $false
                                continue
                            }
                            if ($data['name'] -is [string] -and $data['name']) { $name = $data['name'] }
                            $peerMeta = if ($data['peerDependenciesMeta'] -is [Collections.IDictionary]) { $data['peerDependenciesMeta'] } else { $null }
                            foreach ($section in @('dependencies', 'optionalDependencies', 'peerDependencies')) {
                                $edges = $data[$section]
                                if ($null -eq $edges) { continue }
                                if ($edges -isnot [Collections.IDictionary]) { throw 'DEPS_NPM_LOCK_INVALID' }
                                foreach ($dep in $edges.Keys) {
                                    if ($section -ceq 'optionalDependencies') { continue }
                                    if ($section -ceq 'peerDependencies' -and $null -ne $peerMeta -and $peerMeta[$dep] -is [Collections.IDictionary] -and $peerMeta[$dep]['optional'] -eq $true) { continue }
                                    $parent = $item.Key
                                    while ($parent -and -not $packages.Contains("$parent/node_modules/$dep")) {
                                        $ancestor = $parent -replace '(?:^|/)node_modules/(?:@[^/]+/)?[^/]+$', ''
                                        if ($ancestor -ceq $parent) { $parent = ''; break }
                                        $parent = $ancestor
                                    }
                                    if (-not $parent -and -not $packages.Contains("node_modules/$dep")) { $complete = $false }
                                }
                            }
                            $entries.Add([ordered]@{ name = $name; version = $data['version']; ecosystem = 'npm'; stack = 'ts-web'; file = $npmLockRel; license = $data['license'] })
                        }
                        if ($complete) { $completeNpmCount++ }
                    } elseif ($lock['lockfileVersion'] -ne 1) {
                        throw 'DEPS_NPM_LOCK_INVALID'
                    }
                } catch {
                    $errors.Add([ordered]@{ stack = 'ts-web'; file = $npmLockRel; code = 'DEPS_NPM_LOCK_INVALID' })
                }
            } elseif ([IO.File]::Exists($pnpmPath)) {
                $lockedNpmCount++
                $sources.Add($pnpmLockRel)
                $pnpmText = [IO.File]::ReadAllText($pnpmPath, $script:DepsUtf8) -replace "`r`n", "`n"
                $verMatch = [regex]::Match($pnpmText, '(?m)^lockfileVersion\s*:\s*[''"]?(6|9)(?:\.\d+)?[''"]?\s*$')
                if ($verMatch.Success) {
                    $seenPnpmNames = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
                    $seenPkgCount = 0
                    $pnpmLines = $pnpmText -split "`n"
                    $inPackages = $false
                    $curPkgLicense = $null
                    foreach ($pl in $pnpmLines) {
                        if ($pl -match '^[A-Za-z0-9_-]+\s*:') {
                            $inPackages = ($pl -match '^packages\s*:\s*(?:#.*)?$')
                            continue
                        }
                        if (-not $inPackages) { continue }
                        if ($pl -match "^  ['`"]?/?((?:@[^/@'`"\s]+/)?[^/@'`"\s]+)@([0-9]+\.[0-9]+\.[0-9]+[^'`"\s(:]*)") {
                            $pName = $Matches[1]
                            $pVer = $Matches[2]
                            $null = $seenPnpmNames.Add($pName)
                            $seenPkgCount++
                            $entries.Add([ordered]@{ name = $pName; version = $pVer; ecosystem = 'npm'; stack = 'ts-web'; file = $pnpmLockRel; license = $null })
                        }
                    }
                    $manifest = Read-DepsNpmManifest $m.FullPath
                    $complete = $true
                    $declaredAny = $false
                    foreach ($section in @('dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies')) {
                        $declared = $manifest[$section]
                        if ($declared -isnot [Collections.IDictionary]) { continue }
                        foreach ($dep in $declared.Keys) {
                            $declaredAny = $true
                            if (-not $seenPnpmNames.Contains([string]$dep)) { $complete = $false }
                        }
                    }
                    if ($declaredAny -and $seenPkgCount -eq 0) { $complete = $false }
                    if ($complete) { $completeNpmCount++ }
                }
            }
        }
        if ($npmManifests.Count -gt 0 -and $lockedNpmCount -eq $npmManifests.Count -and $completeNpmCount -eq $npmManifests.Count) {
            $covered.Add('ts-web')
        }
    }

    $uvPath = Join-Path $Root 'uv.lock'
    if (('py-api' -in $Stacks -or 'py-data' -in $Stacks) -and [IO.File]::Exists($uvPath)) {
        $sources.Add('uv.lock')
        $uvText = ([IO.File]::ReadAllText($uvPath, $script:DepsUtf8) -replace "`r`n", "`n")
        $uvBlocks = $uvText -split '(?m)^\[\[package\]\][ \t]*\r?$'
        $uvComplete = $uvBlocks.Count -gt 1 -and $uvBlocks[0] -match '(?m)^version\s*=\s*1\s*$'
        if ($uvComplete) {
            $uvPkgNames = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
            $pyStackLabel = if ('py-api' -in $Stacks) { 'py-api' } else { 'py-data' }
            foreach ($ub in ($uvBlocks | Select-Object -Skip 1)) {
                $nMatch = [regex]::Match($ub, '(?m)^name\s*=\s*"([^"]+)"')
                $vMatch = [regex]::Match($ub, '(?m)^version\s*=\s*"([^"]+)"')
                if (-not ($nMatch.Success -and $vMatch.Success)) { $uvComplete = $false; continue }
                $rawUvName = $nMatch.Groups[1].Value.Trim()
                $rawUvVer = $vMatch.Groups[1].Value.Trim()
                $normUvName = ($rawUvName -replace '[-_.]+', '-').ToLowerInvariant()
                $null = $uvPkgNames.Add($normUvName)
                if ($ub -match '(?m)^source\s*=\s*\{\s*virtual\s*=') { continue }
                $entries.Add([ordered]@{ name = $normUvName; version = $rawUvVer; ecosystem = 'pypi'; stack = $pyStackLabel; file = 'uv.lock'; license = $null })
            }
            $pyProjPath = Join-Path $Root 'pyproject.toml'
            if ([IO.File]::Exists($pyProjPath)) {
                $pyRaw = [IO.File]::ReadAllText($pyProjPath, $script:DepsUtf8) -replace "`r`n", "`n"
                $pyProjName = ''
                if ($pyRaw -match '(?ms)^\[project\].*?^name\s*=\s*["'']([^"'']+)["'']') {
                    $pyProjName = ($Matches[1] -replace '[-_.]+', '-').ToLowerInvariant()
                }
                foreach ($depMatch in [regex]::Matches($pyRaw, '["'']([A-Za-z0-9][A-Za-z0-9_.-]*)\s*(?:==|>=|<=|~=|!=|>|<)[^"'']*["'']')) {
                    $normDep = ($depMatch.Groups[1].Value.Trim() -replace '[-_.]+', '-').ToLowerInvariant()
                    if ($normDep -and $normDep -cne $pyProjName -and -not $uvPkgNames.Contains($normDep)) {
                        $uvComplete = $false
                    }
                }
            }
            if ($uvComplete) {
                if ('py-api' -in $Stacks) { $covered.Add('py-api') }
                if ('py-data' -in $Stacks) { $covered.Add('py-data') }
            }
        }
    }

    $cargoPath = Join-Path $Root 'Cargo.lock'
    if ('rust-service' -in $Stacks -and [IO.File]::Exists($cargoPath)) {
        $sources.Add('Cargo.lock')
        $cargoText = [IO.File]::ReadAllText($cargoPath, $script:DepsUtf8)
        $blocks = $cargoText -split '(?m)^\[\[package\]\][ \t]*\r?$'
        $complete = $blocks.Count -gt 1 -and $blocks[0] -match '(?m)^version\s*=\s*[34]\s*$'
        foreach ($block in ($blocks | Select-Object -Skip 1)) {
            $nameMatch = [regex]::Match($block, '(?m)^name\s*=\s*"([A-Za-z0-9_-]+)"')
            $versionMatch = [regex]::Match($block, '(?m)^version\s*=\s*"(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?)"')
            if (-not ($nameMatch.Success -and $versionMatch.Success)) { $complete = $false; continue }
            $entries.Add([ordered]@{ name = $nameMatch.Groups[1].Value; version = $versionMatch.Groups[1].Value; ecosystem = 'cargo'; stack = 'rust-service'; file = 'Cargo.lock'; license = $null })
        }
        if ($complete) { $covered.Add('rust-service') }
    }

    return [ordered]@{ entries = @($entries); sources = @($sources); covered = @($covered); errors = @($errors) }
}

function Get-DepsCopyleftLicenses {
    param($Expression)

    if ($Expression -is [Collections.IDictionary]) { $Expression = $Expression['type'] }
    if ($Expression -isnot [string]) { return }
    foreach ($match in [regex]::Matches($Expression, '(?i)(?<![A-Za-z0-9.-])(?:AGPL|GPL)-[0-9][A-Za-z0-9.+-]*(?![A-Za-z0-9.-])')) {
        $match.Value
    }
}

function Invoke-DfDepsAudit {
    <#
    .SYNOPSIS
    Reports offline policy, lockfile resolution, and vulnerability coverage.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ProjectRoot,
        [ValidateSet('C1', 'C2', 'C3')][string]$Tier,
        [AllowEmptyCollection()][string[]]$SpdxLicenseAllowlist = @(),
        [string]$ControlPlanePolicyPath,
        [switch]$ScanVulnerabilities
    )
    Get-DepsAudit @PSBoundParameters
}

function Get-DepsAudit {
    <#
    .SYNOPSIS
    Runs offline supply-chain quarantine, lockfile, and pinning checks.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ProjectRoot,
        [ValidateSet('C1', 'C2', 'C3')][string]$Tier,
        [AllowEmptyCollection()][string[]]$SpdxLicenseAllowlist = @(),
        [string]$ControlPlanePolicyPath,
        [switch]$ScanVulnerabilities,
        [ref]$LockInventoryResult
    )

    $root = Assert-KbLocalPath -Path $ProjectRoot -MustExist $true
    if (-not [IO.Directory]::Exists($root)) { throw 'DEPS_PROJECT_ROOT_NOT_DIR' }

    $licenseAllowListSet = [Collections.Generic.List[string]]::new()
    foreach ($lic in $SpdxLicenseAllowlist) {
        if ($lic -is [string] -and -not [string]::IsNullOrWhiteSpace($lic)) {
            $licenseAllowListSet.Add($lic.Trim())
        }
    }
    if (-not [string]::IsNullOrWhiteSpace($ControlPlanePolicyPath)) {
        $cpPolicyResolved = Assert-KbLocalPath -Path $ControlPlanePolicyPath -MustExist $true
        $cpPolicyObj = Read-DepsJsonObject $cpPolicyResolved 'DEPS_CONTROL_PLANE_POLICY_INVALID'
        if ($cpPolicyObj['spdxLicenseAllowlist'] -is [array]) {
            foreach ($lic in $cpPolicyObj['spdxLicenseAllowlist']) {
                if ($lic -is [string] -and -not [string]::IsNullOrWhiteSpace($lic)) {
                    $licenseAllowListSet.Add($lic.Trim())
                }
            }
        }
    }
    $licenseAllowlist = @($licenseAllowListSet | Select-Object -Unique)

    $ignoredEtalonAllowlist = $false
    $licenseInputs = [Collections.Generic.List[object]]::new()
    $effectiveTier = if (-not [string]::IsNullOrWhiteSpace($Tier)) { $Tier.ToUpperInvariant() } else { 'C2' }
    $etalonPath = Join-Path $root '.etalon.json'
    if ([IO.File]::Exists($etalonPath)) {
        try {
            $etalon = [IO.File]::ReadAllText($etalonPath, $script:DepsUtf8) | ConvertFrom-Json -AsHashtable -ErrorAction Stop
            if ([string]::IsNullOrWhiteSpace($Tier) -and $etalon.ContainsKey('tier') -and ($etalon['tier'] -cin @('C1', 'C2', 'C3'))) {
                $effectiveTier = [string]$etalon['tier']
            }
            if ($etalon['spdxLicenseAllowlist'] -is [array] -and $etalon['spdxLicenseAllowlist'].Count -gt 0) {
                $ignoredEtalonAllowlist = $true
            }
        } catch {}
    }

    $lockSeverity = if ($effectiveTier -ceq 'C3') { 'error' } else { 'warning' }
    $misePresent = [IO.File]::Exists((Join-Path $root 'mise.toml'))
    $detectedStacks = [Collections.Generic.List[string]]::new()
    $findings = [Collections.Generic.List[object]]::new()
    if ($ignoredEtalonAllowlist) {
        Add-DepsFinding -Findings $findings -Severity 'info' -Code 'DEPS_ETALON_ALLOWLIST_IGNORED' -Stack 'policy' -File '.etalon.json' -Message 'Ignored spdxLicenseAllowlist in project .etalon.json; license exceptions must originate from the control plane.'
    }

    # 1. ts-web (root + nested package.json up to depth 3)
    $npmManifests = @(Find-DepsNpmManifests -Root $root)
    if ($npmManifests.Count -gt 0) {
        $detectedStacks.Add('ts-web')
        foreach ($m in $npmManifests) {
            $pkgDir = $m.DirFull
            $relPkg = $m.RelPath
            $hasLock = @('pnpm-lock.yaml', 'package-lock.json', 'yarn.lock', 'bun.lock', 'bun.lockb') |
                Where-Object { [IO.File]::Exists((Join-Path $pkgDir $_)) } |
                Select-Object -First 1
            if (-not $hasLock) {
                Add-DepsFinding -Findings $findings -Severity $lockSeverity -Code 'DEPS_TS_LOCKFILE_MISSING' -Stack 'ts-web' -File $relPkg -Message "Missing Node/pnpm/npm/yarn lockfile alongside $relPkg."
            }

            $localNpmrc = Join-Path $pkgDir '.npmrc'
            $rootNpmrc = Join-Path $root '.npmrc'
            $npmrcPath = if ([IO.File]::Exists($localNpmrc)) { $localNpmrc } elseif ([IO.File]::Exists($rootNpmrc)) { $rootNpmrc } else { $null }
            $npmrcRel = if ([string]::IsNullOrWhiteSpace($m.RelDir)) { '.npmrc' } else { "$($m.RelDir)/.npmrc" }
            if ($null -eq $npmrcPath) {
                Add-DepsFinding -Findings $findings -Severity 'error' -Code 'DEPS_NPMRC_QUARANTINE_MISSING' -Stack 'ts-web' -File $npmrcRel -Message 'Missing .npmrc with 7-day release quarantine (min-release-age=7 for npm or minimum-release-age=10080 for pnpm).'
                Add-DepsFinding -Findings $findings -Severity 'error' -Code 'DEPS_NPMRC_SAVE_EXACT_MISSING' -Stack 'ts-web' -File $npmrcRel -Message 'Missing .npmrc with save-exact=true.'
            } else {
                $npmrcRelReport = [IO.Path]::GetRelativePath($root, $npmrcPath).Replace('\', '/')
                $npmrcLines = ([IO.File]::ReadAllText($npmrcPath, $script:DepsUtf8) -replace "`r`n", "`n") -split "`n"
                $lastMinReleaseAgeDaysRaw = $null
                $lastMinimumReleaseAgeMinsRaw = $null
                $lastSaveExactRaw = $null
                foreach ($rawLine in $npmrcLines) {
                    $trimmedLine = $rawLine.Trim()
                    if ([string]::IsNullOrEmpty($trimmedLine) -or $trimmedLine.StartsWith('#') -or $trimmedLine.StartsWith(';')) { continue }
                    if ($trimmedLine -match '^(?i)min-release-age\s*=\s*(.+?)\s*(?:[#;].*)?$') {
                        $lastMinReleaseAgeDaysRaw = $Matches[1].Trim()
                    } elseif ($trimmedLine -match '^(?i)minimum-release-age\s*=\s*(.+?)\s*(?:[#;].*)?$') {
                        $lastMinimumReleaseAgeMinsRaw = $Matches[1].Trim()
                    } elseif ($trimmedLine -match '^(?i)save-exact\s*=\s*(.+?)\s*(?:[#;].*)?$') {
                        $lastSaveExactRaw = $Matches[1].Trim()
                    }
                }
                [int]$parsedDays = 0
                [int]$parsedMins = 0
                $hasValidNpmAge = ($null -ne $lastMinReleaseAgeDaysRaw) -and [int]::TryParse($lastMinReleaseAgeDaysRaw, [ref]$parsedDays) -and ($parsedDays -ge 7)
                $hasValidPnpmAge = ($null -ne $lastMinimumReleaseAgeMinsRaw) -and [int]::TryParse($lastMinimumReleaseAgeMinsRaw, [ref]$parsedMins) -and ($parsedMins -ge 10080)
                $usesPnpmLock = [IO.File]::Exists((Join-Path $pkgDir 'pnpm-lock.yaml'))
                $usesNpmLock = [IO.File]::Exists((Join-Path $pkgDir 'package-lock.json'))
                $hasValidReleaseAge = if ($usesPnpmLock -and -not $usesNpmLock) {
                    $hasValidPnpmAge
                } elseif ($usesNpmLock -and -not $usesPnpmLock) {
                    $hasValidNpmAge
                } else {
                    ($hasValidNpmAge -or $hasValidPnpmAge) -and
                    -not (($null -ne $lastMinReleaseAgeDaysRaw) -and -not $hasValidNpmAge) -and
                    -not (($null -ne $lastMinimumReleaseAgeMinsRaw) -and -not $hasValidPnpmAge)
                }
                if (-not $hasValidReleaseAge) {
                    $qMsg = if ($usesNpmLock -and -not $usesPnpmLock) {
                        '.npmrc must set min-release-age>=7 (7 days for npm 12+).'
                    } elseif ($usesPnpmLock -and -not $usesNpmLock) {
                        '.npmrc must set minimum-release-age>=10080 (7 days for pnpm).'
                    } else {
                        '.npmrc must set min-release-age>=7 (npm) or minimum-release-age>=10080 (pnpm).'
                    }
                    Add-DepsFinding -Findings $findings -Severity 'error' -Code 'DEPS_NPMRC_QUARANTINE_MISSING' -Stack 'ts-web' -File $npmrcRelReport -Message $qMsg
                }
                if ($null -eq $lastSaveExactRaw -or -not $lastSaveExactRaw.Equals('true', [StringComparison]::OrdinalIgnoreCase)) {
                    Add-DepsFinding -Findings $findings -Severity 'error' -Code 'DEPS_NPMRC_SAVE_EXACT_MISSING' -Stack 'ts-web' -File $npmrcRelReport -Message '.npmrc must enable save-exact=true.'
                }
            }

            try {
                $pkg = Read-DepsNpmManifest $m.FullPath
                $licenseInputs.Add([ordered]@{ name = $pkg['name']; stack = 'ts-web'; file = $relPkg; license = $pkg['license'] })
                foreach ($depSec in @('dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies')) {
                    if ($pkg.ContainsKey($depSec) -and ($pkg[$depSec] -is [Collections.IDictionary])) {
                        foreach ($entry in $pkg[$depSec].GetEnumerator()) {
                            $ver = ([string]$entry.Value).Trim()
                            if ([string]::IsNullOrEmpty($ver) -or ($ver -in @('*', 'latest', 'next', 'canary'))) {
                                Add-DepsFinding -Findings $findings -Severity 'error' -Code 'DEPS_TS_UNPINNED_VERSION' -Stack 'ts-web' -File $relPkg -Message "Unpinned dependency '$($entry.Key)': '$ver'."
                            } elseif ($effectiveTier -ceq 'C3' -and $ver -match '^[\^~]') {
                                Add-DepsFinding -Findings $findings -Severity 'warning' -Code 'DEPS_TS_FLOATING_RANGE' -Stack 'ts-web' -File $relPkg -Message "Floating semver range under tier C3 for '$($entry.Key)': '$ver'."
                            }
                        }
                    }
                }
            } catch {
                Add-DepsFinding -Findings $findings -Severity 'error' -Code 'DEPS_TS_INVALID_PACKAGE_JSON' -Stack 'ts-web' -File $relPkg -Message "Invalid JSON in $relPkg."
            }
        }
    }

    # 2. py-api / py-data
    $pyPath = Join-Path $root 'pyproject.toml'
    $pyDataMarker = Join-Path $root 'src/pipeline.py'
    if ([IO.File]::Exists($pyPath)) {
        if ([IO.File]::Exists((Join-Path $root 'src/app.py')) -or -not [IO.File]::Exists($pyDataMarker)) {
            $detectedStacks.Add('py-api')
        }
        if ([IO.File]::Exists($pyDataMarker)) {
            $detectedStacks.Add('py-data')
        }
        $hasPyLock = @('uv.lock', 'poetry.lock', 'requirements.lock', 'pdm.lock') |
            Where-Object { [IO.File]::Exists((Join-Path $root $_)) } |
            Select-Object -First 1
        if (-not $hasPyLock) {
            Add-DepsFinding -Findings $findings -Severity $lockSeverity -Code 'DEPS_PY_LOCKFILE_MISSING' -Stack 'py-api' -File 'pyproject.toml' -Message 'Missing Python lockfile (uv.lock / poetry.lock / requirements.lock).'
        }
        $pyLines = ([IO.File]::ReadAllText($pyPath, $script:DepsUtf8) -replace "`r`n", "`n") -split "`n"
        $inPyDepSection = $false
        $pyUnpinned = $false
        foreach ($rawPyLine in $pyLines) {
            $trimmedPy = $rawPyLine.Trim()
            if ([string]::IsNullOrEmpty($trimmedPy) -or $trimmedPy.StartsWith('#')) { continue }
            if ($trimmedPy -match '^\[([^\]]+)\]') {
                $secName = $Matches[1].Trim().ToLowerInvariant()
                $inPyDepSection = ($secName -eq 'project' -or $secName -eq 'project.optional-dependencies' -or $secName -eq 'dependency-groups' -or $secName -eq 'tool.poetry.dependencies' -or $secName -eq 'tool.poetry.dev-dependencies' -or $secName -like 'tool.poetry.group.*')
                continue
            }
            if ($inPyDepSection -and (
                $trimmedPy -match '["'']\s*[A-Za-z0-9_.-]+\s*(?:==\s*\*|~=\s*\*|\*)\s*["'']' -or
                $trimmedPy -match '^[A-Za-z0-9_.-]+\s*=\s*["'']\s*\*\s*["'']'
            )) {
                $pyUnpinned = $true
                break
            }
        }
        if ($pyUnpinned) {
            Add-DepsFinding -Findings $findings -Severity 'error' -Code 'DEPS_PY_UNPINNED_VERSION' -Stack 'py-api' -File 'pyproject.toml' -Message 'Wildcard * dependency version found in pyproject.toml.'
        }
    }

    # 3. go-service
    $goModPath = Join-Path $root 'go.mod'
    if ([IO.File]::Exists($goModPath)) {
        $detectedStacks.Add('go-service')
        $goText = [IO.File]::ReadAllText($goModPath, $script:DepsUtf8)
        $goVerMatch = [regex]::Match($goText, '(?m)^\s*go\s+(\d+)\.(\d+)(?:\.\d+)?\s*$')
        if (-not $goVerMatch.Success) {
            Add-DepsFinding -Findings $findings -Severity 'error' -Code 'DEPS_GO_VERSION_MISSING' -Stack 'go-service' -File 'go.mod' -Message 'Missing go directive in go.mod.'
        } else {
            $maj = [int]$goVerMatch.Groups[1].Value
            $min = [int]$goVerMatch.Groups[2].Value
            if ($maj -lt 1 -or ($maj -eq 1 -and $min -lt 22)) {
                Add-DepsFinding -Findings $findings -Severity 'error' -Code 'DEPS_GO_VERSION_TOO_OLD' -Stack 'go-service' -File 'go.mod' -Message "Go toolchain version $maj.$min is below minimum supported 1.22."
            }
        }
        if ($goText -match '(?m)^\s*require(?:\s+|\s*\()' -and -not [IO.File]::Exists((Join-Path $root 'go.sum'))) {
            Add-DepsFinding -Findings $findings -Severity $lockSeverity -Code 'DEPS_GO_SUM_MISSING' -Stack 'go-service' -File 'go.sum' -Message 'Missing go.sum alongside go.mod require block.'
        }
    }

    # 4. flutter-app
    $pubPath = Join-Path $root 'pubspec.yaml'
    if ([IO.File]::Exists($pubPath)) {
        $detectedStacks.Add('flutter-app')
        $pubLines = ([IO.File]::ReadAllText($pubPath, $script:DepsUtf8) -replace "`r`n", "`n") -split "`n"
        $inPubDepSection = $false
        $pubUnpinned = $false
        foreach ($rawPubLine in $pubLines) {
            if ($rawPubLine -match '^\s*(?:#.*)?$') { continue }
            if ($rawPubLine -match '^([A-Za-z0-9_-]+)\s*:') {
                $topKey = $Matches[1].Trim().ToLowerInvariant()
                $inPubDepSection = ($topKey -in @('dependencies', 'dev_dependencies', 'dependency_overrides'))
                continue
            }
            if ($inPubDepSection -and $rawPubLine -match '^\s+[A-Za-z0-9_.-]+\s*:\s*(?:any)?\s*(?:#.*)?$') {
                $pubUnpinned = $true
                break
            }
        }
        if ($pubUnpinned) {
            Add-DepsFinding -Findings $findings -Severity 'error' -Code 'DEPS_FLUTTER_ANY_VERSION' -Stack 'flutter-app' -File 'pubspec.yaml' -Message "Unpinned 'any' or empty dependency found in pubspec.yaml."
        }
        if (-not [IO.File]::Exists((Join-Path $root 'pubspec.lock'))) {
            Add-DepsFinding -Findings $findings -Severity $lockSeverity -Code 'DEPS_FLUTTER_LOCKFILE_MISSING' -Stack 'flutter-app' -File 'pubspec.lock' -Message 'Missing pubspec.lock.'
        }
    }

    # 5. docker-infra
    $dockPath = Join-Path $root 'Dockerfile'
    if ([IO.File]::Exists($dockPath)) {
        $detectedStacks.Add('docker-infra')
        $dockLines = ($script:DepsUtf8.GetString([IO.File]::ReadAllBytes($dockPath)) -replace "`r`n", "`n") -split "`n"
        $stageAliases = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
        $globalArgs = [Collections.Generic.Dictionary[string, string]]::new([StringComparer]::Ordinal)
        $stageVars = [Collections.Generic.Dictionary[string, string]]::new([StringComparer]::Ordinal)
        $inStage = $false
        $lastUser = ''

        foreach ($rawLine in $dockLines) {
            $line = ($rawLine -replace '#.*$', '').Trim()
            if ([string]::IsNullOrEmpty($line)) { continue }
            $argMatch = [regex]::Match($line, '^(?i)ARG\s+([A-Za-z_][A-Za-z0-9_]*)(?:=(.*))?$')
            if ($argMatch.Success) {
                $argName = $argMatch.Groups[1].Value
                $argVal = $argMatch.Groups[2].Value.Trim()
                if ($argVal.Length -ge 2 -and (($argVal.StartsWith('"') -and $argVal.EndsWith('"')) -or ($argVal.StartsWith("'") -and $argVal.EndsWith("'")))) {
                    $argVal = $argVal.Substring(1, $argVal.Length - 2)
                }
                if (-not $inStage) {
                    $globalArgs[$argName] = if ($argMatch.Groups[2].Success) { $argVal } else { '' }
                } else {
                    $stageVars[$argName] = if ($argMatch.Groups[2].Success) { $argVal } elseif ($globalArgs.ContainsKey($argName)) { $globalArgs[$argName] } else { '' }
                }
                continue
            }
            $envMatch = [regex]::Match($line, '^(?i)ENV\s+([A-Za-z_][A-Za-z0-9_]*)(?:=(.*)|\s+(.*))$')
            if ($envMatch.Success -and $inStage) {
                $ev = (if ($envMatch.Groups[2].Success) { $envMatch.Groups[2].Value } else { $envMatch.Groups[3].Value }).Trim()
                if ($ev.Length -ge 2 -and (($ev.StartsWith('"') -and $ev.EndsWith('"')) -or ($ev.StartsWith("'") -and $ev.EndsWith("'")))) {
                    $ev = $ev.Substring(1, $ev.Length - 2)
                }
                $stageVars[$envMatch.Groups[1].Value] = $ev
                continue
            }
            $fromMatch = [regex]::Match($line, '^(?i)FROM\s+(?:--\S+\s+)*([^\s]+)(?:\s+(?i)AS\s+([^\s]+))?')
            if ($fromMatch.Success) {
                $inStage = $true
                $stageVars.Clear()
                $lastUser = ''
                $img = Expand-DepsDockerArgValue -Value $fromMatch.Groups[1].Value -ArgDefs $globalArgs
                $alias = $fromMatch.Groups[2].Value
                $leafImg = ($img -split '/')[-1]
                if ($img -match '(?<!\$)\$\{?[A-Za-z_][A-Za-z0-9_]*') {
                    Add-DepsFinding -Findings $findings -Severity 'error' -Code 'DEPS_DOCKER_UNRESOLVED_BASE_IMAGE' -Stack 'docker-infra' -File 'Dockerfile' -Message "Unresolved ARG placeholder in FROM base image '$img'."
                } elseif (-not ($img.Equals('scratch', [StringComparison]::OrdinalIgnoreCase)) -and
                    -not $stageAliases.Contains($img)) {
                    if ($leafImg -match ':latest$' -or ($leafImg -notmatch '[:@]')) {
                        Add-DepsFinding -Findings $findings -Severity 'error' -Code 'DEPS_DOCKER_FLOATING_TAG' -Stack 'docker-infra' -File 'Dockerfile' -Message "Floating or untagged base image '$img' is forbidden."
                    }
                }
                if (-not [string]::IsNullOrWhiteSpace($alias)) {
                    $null = $stageAliases.Add($alias)
                }
                continue
            }
            $userMatch = [regex]::Match($line, '^(?i)USER\s+([^\s]+)')
            if ($userMatch.Success) {
                $lastUser = Expand-DepsDockerArgValue -Value $userMatch.Groups[1].Value -ArgDefs $stageVars
            }
        }

        $lastUid = if ([string]::IsNullOrWhiteSpace($lastUser)) { '' } else { ($lastUser -split ':', 2)[0] }
        [bigint]$parsedUid = 0
        $isZeroUid = ($lastUid -match '^[+-]?[0-9]+$' -and [bigint]::TryParse($lastUid, [Globalization.NumberStyles]::AllowLeadingSign, [Globalization.CultureInfo]::InvariantCulture, [ref]$parsedUid) -and $parsedUid -eq 0)
        if ([string]::IsNullOrWhiteSpace($lastUser) -or $lastUser -match '(?<!\$)\$\{?[A-Za-z_][A-Za-z0-9_]*' -or $lastUid -match '^(?i)root$' -or $isZeroUid) {
            Add-DepsFinding -Findings $findings -Severity 'error' -Code 'DEPS_DOCKER_ROOT_USER' -Stack 'docker-infra' -File 'Dockerfile' -Message 'Dockerfile must drop privileges to a non-root USER.'
        }
        if (-not [IO.File]::Exists((Join-Path $root '.dockerignore'))) {
            Add-DepsFinding -Findings $findings -Severity 'warning' -Code 'DEPS_DOCKER_IGNORE_MISSING' -Stack 'docker-infra' -File '.dockerignore' -Message 'Missing .dockerignore alongside Dockerfile.'
        }
    }

    # 6. rust-service
    $cargoPath = Join-Path $root 'Cargo.toml'
    if ([IO.File]::Exists($cargoPath)) {
        $detectedStacks.Add('rust-service')
        if (-not [IO.File]::Exists((Join-Path $root 'Cargo.lock'))) {
            Add-DepsFinding -Findings $findings -Severity $lockSeverity -Code 'DEPS_RUST_LOCKFILE_MISSING' -Stack 'rust-service' -File 'Cargo.lock' -Message 'Missing Cargo.lock alongside Cargo.toml.'
        }
        $cargoLines = ([IO.File]::ReadAllText($cargoPath, $script:DepsUtf8) -replace "`r`n", "`n") -split "`n"
        $inCargoDepSec = $false
        $rustUnpinned = $false
        foreach ($rawCargoLine in $cargoLines) {
            $trimmedCargo = ($rawCargoLine -replace '#.*$', '').Trim()
            if ([string]::IsNullOrEmpty($trimmedCargo)) { continue }
            if ($trimmedCargo -match '^\[([^\]]+)\]$') {
                $cSec = $Matches[1].Trim().ToLowerInvariant()
                $inCargoDepSec = ($cSec -in @('dependencies', 'dev-dependencies', 'build-dependencies', 'workspace.dependencies')) -or
                    ($cSec -match '^target\.[^.]+\.(?:dev-|build-)?dependencies$')
                continue
            }
            if ($inCargoDepSec) {
                if ($trimmedCargo -match '^[A-Za-z0-9_.-]+\s*=\s*["'']\s*\*?\s*["'']$' -and $trimmedCargo -match '=\s*["'']\s*\*') {
                    $rustUnpinned = $true
                    break
                }
                if ($trimmedCargo -match '^[A-Za-z0-9_.-]+\s*=\s*\{(.+)\}$') {
                    $inlineBody = $Matches[1]
                    if ($inlineBody -match '(?i)\bversion\s*=\s*["'']\s*\*\s*["'']') {
                        $rustUnpinned = $true
                        break
                    }
                    if ($inlineBody -match '(?i)\bgit\s*=' -and $inlineBody -notmatch '(?i)\b(?:rev|tag)\s*=') {
                        $rustUnpinned = $true
                        break
                    }
                }
            }
        }
        if ($rustUnpinned) {
            Add-DepsFinding -Findings $findings -Severity 'error' -Code 'DEPS_RUST_UNPINNED_VERSION' -Stack 'rust-service' -File 'Cargo.toml' -Message 'Wildcard * or unpinned git dependency found in Cargo.toml.'
        }
    }

    # 7. dotnet-api
    $csprojFiles = @(
        Get-ChildItem -LiteralPath $root -Filter '*.csproj' -File -Recurse -Depth 3 -ErrorAction SilentlyContinue |
            Where-Object {
                $relParts = $_.FullName.Substring($root.Length).TrimStart('\', '/') -split '[\\/]'
                -not ($relParts | Where-Object { $_ -in @('bin', 'obj', '.git', 'node_modules', '.worktrees') })
            }
    )
    $dirPkgPropsPath = Join-Path $root 'Directory.Packages.props'
    $dirBuildPropsPath = Join-Path $root 'Directory.Build.props'
    $hasDirPkgProps = [IO.File]::Exists($dirPkgPropsPath)
    if ($csprojFiles.Count -gt 0 -or $hasDirPkgProps) {
        $detectedStacks.Add('dotnet-api')
        if (-not [IO.File]::Exists((Join-Path $root 'packages.lock.json'))) {
            Add-DepsFinding -Findings $findings -Severity $lockSeverity -Code 'DEPS_DOTNET_LOCKFILE_MISSING' -Stack 'dotnet-api' -File 'packages.lock.json' -Message 'Missing NuGet lockfile (packages.lock.json).'
        }
        $buildPropsLockEnabled = $false
        if ([IO.File]::Exists($dirBuildPropsPath)) {
            $bpText = [IO.File]::ReadAllText($dirBuildPropsPath, $script:DepsUtf8)
            if ($bpText -match '(?i)<RestorePackagesWithLockFile>\s*true\s*</RestorePackagesWithLockFile>') {
                $buildPropsLockEnabled = $true
            }
        }
        $xmlScanTargets = [Collections.Generic.List[object]]::new()
        foreach ($cf in $csprojFiles) {
            $relCsproj = $cf.FullName.Substring($root.Length).TrimStart('\', '/') -replace '\\', '/'
            $csText = [IO.File]::ReadAllText($cf.FullName, $script:DepsUtf8)
            if (-not $buildPropsLockEnabled -and $csText -notmatch '(?i)<RestorePackagesWithLockFile>\s*true\s*</RestorePackagesWithLockFile>') {
                Add-DepsFinding -Findings $findings -Severity 'warning' -Code 'DEPS_DOTNET_LOCK_MODE_DISABLED' -Stack 'dotnet-api' -File $relCsproj -Message 'Enable <RestorePackagesWithLockFile>true</RestorePackagesWithLockFile>.'
            }
            $xmlScanTargets.Add([pscustomobject]@{ Rel = $relCsproj; Text = $csText })
        }
        if ($hasDirPkgProps) {
            $xmlScanTargets.Add([pscustomobject]@{ Rel = 'Directory.Packages.props'; Text = [IO.File]::ReadAllText($dirPkgPropsPath, $script:DepsUtf8) })
        }
        foreach ($xt in $xmlScanTargets) {
            $pkgMatches = [regex]::Matches($xt.Text, '<(?:PackageReference|PackageVersion)\b[^>]*\bVersion\s*=\s*["'']([^"'']*)["'']', [Text.RegularExpressions.RegexOptions]::IgnoreCase)
            foreach ($pm in $pkgMatches) {
                $verVal = $pm.Groups[1].Value.Trim()
                if ([string]::IsNullOrEmpty($verVal) -or $verVal.Contains('*')) {
                    Add-DepsFinding -Findings $findings -Severity 'error' -Code 'DEPS_DOTNET_UNPINNED_VERSION' -Stack 'dotnet-api' -File $xt.Rel -Message "Wildcard or empty NuGet package version '$verVal' is forbidden."
                    break
                }
            }
        }
    }

    # 8. db-stack (compose.data.yaml)
    $dbComposePath = Join-Path $root 'compose.data.yaml'
    if ([IO.File]::Exists($dbComposePath)) {
        $detectedStacks.Add('db-stack')
        $dbLines = ([IO.File]::ReadAllText($dbComposePath, $script:DepsUtf8) -replace "`r`n", "`n") -split "`n"
        foreach ($rawDbLine in $dbLines) {
            $cleanDb = ($rawDbLine -replace '#.*$', '').Trim()
            if ($cleanDb -match '^(?i)image\s*:\s*["'']?([^\s"''#]+)["'']?$') {
                $dbImg = $Matches[1]
                $dbLeaf = ($dbImg -split '/')[-1]
                if ($dbLeaf -match ':latest$' -or ($dbLeaf -notmatch '[:@]')) {
                    Add-DepsFinding -Findings $findings -Severity 'error' -Code 'DEPS_DB_FLOATING_IMAGE' -Stack 'db-stack' -File 'compose.data.yaml' -Message "Floating or untagged database container image '$dbImg' is forbidden."
                }
            }
        }
    }

    $lockInventory = Get-DepsLockInventory -Root $root -Stacks @($detectedStacks)
    if ($null -ne $LockInventoryResult) { $LockInventoryResult.Value = $lockInventory }
    $blockedLicenses = [Collections.Generic.List[object]]::new()
    $hasRootLicenseMetadata = $false
    $depEntryCount = @($lockInventory.entries).Count
    $depWithLicenseCount = 0
    if ($effectiveTier -in @('C2', 'C3')) {
        $hasRootLicenseMetadata = @($licenseInputs | Where-Object {
            $_.license -is [string] -and -not [string]::IsNullOrWhiteSpace($_.license)
        }).Count -gt 0
        $depWithLicenseCount = @($lockInventory.entries | Where-Object {
            $_.license -is [string] -and -not [string]::IsNullOrWhiteSpace($_.license)
        }).Count
        foreach ($item in (@($licenseInputs) + $lockInventory.entries)) {
            foreach ($license in @(Get-DepsCopyleftLicenses $item.license | Sort-Object -Unique)) {
                if ($license -in $licenseAllowlist) { continue }
                $blockedLicenses.Add([ordered]@{ name = $item.name; license = $license; file = $item.file })
                Add-DepsFinding -Findings $findings -Severity 'error' -Code 'DEPS_SPDX_COPYLEFT' -Stack $item.stack -File $item.file -Message "SPDX license '$license' requires an explicit exception in tier $effectiveTier."
            }
        }
    }
    $guardStatus = if ($blockedLicenses.Count -gt 0) {
        'FAIL'
    } elseif ($effectiveTier -notin @('C2', 'C3')) {
        'NOT_COVERED'
    } elseif ($depEntryCount -gt 0 -and $depWithLicenseCount -eq 0) {
        'NOT_COVERED'
    } elseif (-not ($hasRootLicenseMetadata -or $depWithLicenseCount -gt 0)) {
        'NOT_COVERED'
    } else {
        'PASS'
    }
    $guard = [ordered]@{
        status                    = $guardStatus
        findings                  = @($blockedLicenses)
        dependencyLicenseCoverage = [ordered]@{
            total              = $depEntryCount
            withLicense        = $depWithLicenseCount
            rootLicensePresent = $hasRootLicenseMetadata
        }
    }
    $policyErrors = @($findings | Where-Object { $_['severity'] -ceq 'error' }).Count
    $resolutionComplete = $detectedStacks.Count -gt 0 -and $lockInventory.covered.Count -eq $detectedStacks.Count -and $lockInventory.errors.Count -eq 0
    foreach ($lockError in $lockInventory.errors) {
        Add-DepsFinding -Findings $findings -Severity 'error' -Code $lockError.code -Stack $lockError.stack -File $lockError.file -Message 'Invalid dependency lock JSON or package records.'
    }

    $vulnReport = if ($ScanVulnerabilities) {
        Invoke-OptionalTrivyScan -ProjectRoot $root
    } else {
        [ordered]@{
            source        = $null
            dbVersion     = $null
            snapshotAt    = $null
            status        = 'NOT_COVERED'
            reason        = 'SCAN_NOT_REQUESTED'
            counts        = [ordered]@{ critical = 0; high = 0; medium = 0; low = 0 }
            totalFindings = 0
            truncated     = $false
            findings      = @()
        }
    }
    if ($ScanVulnerabilities -and $vulnReport.status -ceq 'FAIL') {
        foreach ($vf in @($vulnReport.findings | Where-Object { $_['severity'] -in @('CRITICAL', 'HIGH') })) {
            $fixSuffix = if ([string]::IsNullOrWhiteSpace([string]$vf['fixedVersion'])) { '' } else { " (fix: $($vf['fixedVersion']))" }
            Add-DepsFinding -Findings $findings -Severity 'error' -Code ('DEPS_VULN_' + [string]$vf['severity']) -Stack 'trivy' -File ([string]$vf['target']) -Message ("$($vf['id']) in $($vf['package']) $($vf['installedVersion'])$fixSuffix")
        }
    }
    $errCount = @($findings | Where-Object { $_['severity'] -ceq 'error' }).Count
    $warnCount = @($findings | Where-Object { $_['severity'] -ceq 'warning' }).Count
    $infoCount = @($findings | Where-Object { $_['severity'] -ceq 'info' }).Count
    $vulnFailed = ($ScanVulnerabilities -and $vulnReport.status -ceq 'FAIL')
    $status = if ($errCount -gt 0 -or $vulnFailed) { 'fail' } elseif ($ScanVulnerabilities -and $vulnReport.status -ceq 'PASS' -and $resolutionComplete) { 'pass' } else { 'NOT_COVERED' }

    return [pscustomobject][ordered]@{
        schemaVersion  = 1
        status         = $status
        policy         = [ordered]@{
            source = 'studio-dependency-policy'
            dbVersion = $null
            snapshotAt = $null
            status = if ($policyErrors -gt 0) { 'FAIL' } elseif ($detectedStacks.Count -eq 0) { 'NOT_COVERED' } else { 'PASS' }
        }
        resolution     = [ordered]@{
            source = $lockInventory.sources
            dbVersion = $null
            snapshotAt = $null
            status = if ($lockInventory.errors.Count -gt 0) { 'FAIL' } elseif ($resolutionComplete) { 'PASS' } else { 'NOT_COVERED' }
            complete = $resolutionComplete
        }
        vulnerabilities = $vulnReport
        spdxLicenseGuard = $guard
        projectRoot    = $root
        tier           = $effectiveTier
        detectedStacks = @($detectedStacks)
        misePresent    = $misePresent
        summary        = [ordered]@{
            errors   = $errCount
            warnings = $warnCount
            infos    = $infoCount
        }
        findings       = @($findings)
    }
}

function Expand-DepsDockerArgValue {
    param(
        [Parameter(Mandatory)][AllowEmptyString()][string]$Value,
        [Parameter(Mandatory)][Collections.Generic.Dictionary[string, string]]$ArgDefs
    )
    $current = $Value
    $seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    for ($pass = 0; $pass -lt 8; $pass++) {
        if (-not $seen.Add($current)) { return $Value }
        $changed = $false
        $sb = [Text.StringBuilder]::new()
        $pos = 0
        foreach ($m in [regex]::Matches($current, '(?<!\$)(?:\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}|\$([A-Za-z_][A-Za-z0-9_]*))')) {
            $null = $sb.Append($current, $pos, $m.Index - $pos)
            $name = if ($m.Groups[1].Success) { $m.Groups[1].Value } else { $m.Groups[3].Value }
            $val = if ($ArgDefs.ContainsKey($name)) { [string]$ArgDefs[$name] } else { $null }
            if ([string]::IsNullOrEmpty($val) -and $m.Groups[2].Success) { $val = $m.Groups[2].Value }
            if ([string]::IsNullOrEmpty($val)) {
                $null = $sb.Append($m.Value)
            } else {
                $null = $sb.Append($val)
                $changed = $true
            }
            if ($sb.Length -gt 4096) { return $Value }
            $pos = $m.Index + $m.Length
        }
        $null = $sb.Append($current, $pos, $current.Length - $pos)
        if ($sb.Length -gt 4096) { return $Value }
        $current = $sb.ToString()
        if (-not $changed) { break }
    }
    return $current
}

function ConvertTo-SbomCleanVersion {
    param([string]$Raw)
    if ([string]::IsNullOrWhiteSpace($Raw)) { return '0.0.0' }
    $v = $Raw.Trim() -replace '^[~^=<>!v\s]+', ''
    if ($v -match '^([^,\s;]+)') { $v = $Matches[1] }
    if ([string]::IsNullOrWhiteSpace($v)) { return '0.0.0' }
    return $v
}

function Add-SbomComponent {
    param(
        [Parameter(Mandatory)][AllowEmptyCollection()][Collections.Generic.List[object]]$Components,
        [Parameter(Mandatory)][AllowEmptyCollection()][Collections.Generic.HashSet[string]]$SeenKeys,
        [Parameter(Mandatory)][string]$Type,
        [Parameter(Mandatory)][string]$Name,
        [Parameter(Mandatory)][string]$Version,
        [Parameter(Mandatory)][string]$Purl,
        [Parameter(Mandatory)][string]$Stack,
        [Parameter(Mandatory)][string]$SourceFile
    )
    $key = "$Type|$Name|$Version|$Purl"
    if (-not $SeenKeys.Add($key)) { return }
    $Components.Add([ordered]@{
        type       = $Type
        name       = $Name
        version    = $Version
        purl       = $Purl
        'bom-ref'  = $Purl
        properties = @(
            [ordered]@{ name = 'studio:stack'; value = $Stack },
            [ordered]@{ name = 'studio:manifest'; value = $SourceFile }
        )
    })
}

function New-DfSbom {
    <#
    .SYNOPSIS
    Generates a deterministic offline CycloneDX 1.5 JSON SBOM across all 7 Studio stack profiles.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ProjectRoot,
        [string]$OutPath,
        [string]$Timestamp,
        [Nullable[DateTimeOffset]]$TimestampUtc,
        [ValidateSet('declarative-inventory', 'resolved-lock')][string]$Mode,
        [ValidateSet('C1', 'C2', 'C3')][string]$Tier,
        [AllowEmptyCollection()][string[]]$SpdxLicenseAllowlist = @(),
        [string]$ControlPlanePolicyPath
    )

    $root = Assert-KbLocalPath -Path $ProjectRoot -MustExist $true
    if (-not [IO.Directory]::Exists($root)) { throw 'DEPS_PROJECT_ROOT_NOT_DIR' }

    $appName = Split-Path -Leaf $root
    $projectUuid = $null
    $etalonPath = Join-Path $root '.etalon.json'
    if ([IO.File]::Exists($etalonPath)) {
        try {
            $etalon = [IO.File]::ReadAllText($etalonPath, $script:DepsUtf8) | ConvertFrom-Json -AsHashtable -ErrorAction Stop
            if ($etalon.ContainsKey('name') -and -not [string]::IsNullOrWhiteSpace([string]$etalon['name'])) {
                $appName = [string]$etalon['name']
            }
            if ($etalon.ContainsKey('projectId') -and -not [string]::IsNullOrWhiteSpace([string]$etalon['projectId'])) {
                $projectUuid = [string]$etalon['projectId']
            }
        } catch {}
    }

    $auditArgs = @{ ProjectRoot = $root }
    if ($Tier) { $auditArgs.Tier = $Tier }
    if ($SpdxLicenseAllowlist -and $SpdxLicenseAllowlist.Count -gt 0) { $auditArgs.SpdxLicenseAllowlist = $SpdxLicenseAllowlist }
    if (-not [string]::IsNullOrWhiteSpace($ControlPlanePolicyPath)) { $auditArgs.ControlPlanePolicyPath = $ControlPlanePolicyPath }
    $lockInventory = $null
    $auditRes = Get-DepsAudit @auditArgs -LockInventoryResult ([ref]$lockInventory)
    if (@($auditRes.findings | ForEach-Object { $_.code }) -contains 'DEPS_TS_INVALID_PACKAGE_JSON') {
        throw 'DEPS_TS_INVALID_PACKAGE_JSON'
    }
    if ($auditRes.spdxLicenseGuard.status -ceq 'FAIL') {
        $failure = [Management.Automation.ErrorRecord]::new(
            [InvalidOperationException]::new('DEPS_SPDX_COPYLEFT'),
            'DEPS_SPDX_COPYLEFT',
            [Management.Automation.ErrorCategory]::SecurityError,
            [pscustomobject]@{ spdxLicenseGuard = $auditRes.spdxLicenseGuard })
        $PSCmdlet.ThrowTerminatingError($failure)
    }

    if ($lockInventory.errors.Count -gt 0) { throw $lockInventory.errors[0].code }
    if (-not $Mode) {
        $Mode = if ($auditRes.resolution.complete) { 'resolved-lock' } else { 'declarative-inventory' }
    }
    $components = [Collections.Generic.List[object]]::new()
    $seenKeys = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    $unresolvedDockerBases = [Collections.Generic.List[string]]::new()
    $complete = $Mode -eq 'resolved-lock' -and $auditRes.resolution.complete

    if ($Mode -eq 'resolved-lock') {
        foreach ($item in $lockInventory.entries) {
            $encoded = if ($item.name.StartsWith('@')) { '%40' + $item.name.Substring(1) } else { $item.name }
            $purl = "pkg:$($item.ecosystem)/$encoded@$($item.version)"
            Add-SbomComponent -Components $components -SeenKeys $seenKeys -Type 'library' -Name $item.name -Version $item.version -Purl $purl -Stack $item.stack -SourceFile $item.file
        }
    } else {
        # 1. ts-web (root + nested package.json)
        foreach ($m in @(Find-DepsNpmManifests -Root $root)) {
            $pkg = Read-DepsNpmManifest $m.FullPath
            foreach ($depSec in @('dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies')) {
                if (-not $pkg.Contains($depSec)) { continue }
                foreach ($entry in $pkg[$depSec].GetEnumerator()) {
                    $pkgName = $entry.Key
                    $ver = ConvertTo-SbomCleanVersion $entry.Value
                    $encoded = if ($pkgName.StartsWith('@')) { '%40' + $pkgName.Substring(1) } else { $pkgName }
                    $purl = "pkg:npm/$encoded@$ver"
                    Add-SbomComponent -Components $components -SeenKeys $seenKeys -Type 'library' -Name $pkgName -Version $ver -Purl $purl -Stack 'ts-web' -SourceFile $m.RelPath
                }
            }
        }

        # 2. py-api
        $pyPath = Join-Path $root 'pyproject.toml'
        if ([IO.File]::Exists($pyPath)) {
            $pyText = [IO.File]::ReadAllText($pyPath, $script:DepsUtf8) -replace "`r`n", "`n"
            $pyMatches = [regex]::Matches($pyText, '["'']([A-Za-z0-9][A-Za-z0-9_.-]*)\s*(?:==|>=|<=|~=|!=|>|<)\s*([^"'',\s\]]+)[^"'']*["'']')
            foreach ($pm in $pyMatches) {
                $pName = $pm.Groups[1].Value.Trim().ToLowerInvariant()
                $pVer = ConvertTo-SbomCleanVersion $pm.Groups[2].Value
                $purl = "pkg:pypi/$pName@$pVer"
                Add-SbomComponent -Components $components -SeenKeys $seenKeys -Type 'library' -Name $pName -Version $pVer -Purl $purl -Stack 'py-api' -SourceFile 'pyproject.toml'
            }
        }

        # 3. go-service
        $goModPath = Join-Path $root 'go.mod'
        if ([IO.File]::Exists($goModPath)) {
            $goLines = ([IO.File]::ReadAllText($goModPath, $script:DepsUtf8) -replace "`r`n", "`n") -split "`n"
            $inReqBlock = $false
            foreach ($gl in $goLines) {
                $tl = ($gl -replace '//.*$', '').Trim()
                if ([string]::IsNullOrEmpty($tl)) { continue }
                if ($tl -match '^require\s*\($') { $inReqBlock = $true; continue }
                if ($inReqBlock -and $tl -eq ')') { $inReqBlock = $false; continue }
                $reqCandidate = if ($inReqBlock) { $tl } elseif ($tl -match '^require\s+(.+)$') { $Matches[1].Trim() } else { $null }
                if ($null -ne $reqCandidate -and $reqCandidate -match '^([^\s]+)\s+([^\s]+)') {
                    $mod = $Matches[1]
                    $gVer = $Matches[2]
                    $purl = "pkg:golang/$mod@$gVer"
                    Add-SbomComponent -Components $components -SeenKeys $seenKeys -Type 'library' -Name $mod -Version $gVer -Purl $purl -Stack 'go-service' -SourceFile 'go.mod'
                }
            }
        }

        # 4. flutter-app
        $pubPath = Join-Path $root 'pubspec.yaml'
        if ([IO.File]::Exists($pubPath)) {
            $pubLines = ([IO.File]::ReadAllText($pubPath, $script:DepsUtf8) -replace "`r`n", "`n") -split "`n"
            $inPubSec = $false
            foreach ($pl in $pubLines) {
                if ($pl -match '^\s*(?:#.*)?$') { continue }
                if ($pl -match '^([A-Za-z0-9_-]+)\s*:') {
                    $inPubSec = ($Matches[1].Trim().ToLowerInvariant() -in @('dependencies', 'dev_dependencies', 'dependency_overrides'))
                    continue
                }
                if ($inPubSec -and $pl -match '^\s+([A-Za-z0-9_.-]+)\s*:\s*(.+?)\s*(?:#.*)?$') {
                    $dName = $Matches[1].Trim()
                    $rawDVer = $Matches[2].Trim("'`" ")
                    if ($dName -in @('flutter', 'sdk') -or $rawDVer -eq 'flutter') { continue }
                    $dVer = ConvertTo-SbomCleanVersion $rawDVer
                    $purl = "pkg:pub/$dName@$dVer"
                    Add-SbomComponent -Components $components -SeenKeys $seenKeys -Type 'library' -Name $dName -Version $dVer -Purl $purl -Stack 'flutter-app' -SourceFile 'pubspec.yaml'
                }
            }
        }

        # 5. docker-infra
        $dockPath = Join-Path $root 'Dockerfile'
        if ([IO.File]::Exists($dockPath)) {
            $dockLines = ([IO.File]::ReadAllText($dockPath, $script:DepsUtf8) -replace "`r`n", "`n") -split "`n"
            $aliases = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
            $sbomDockerArgs = [Collections.Generic.Dictionary[string, string]]::new([StringComparer]::Ordinal)
            $sbomInStage = $false
            foreach ($dl in $dockLines) {
                $cl = ($dl -replace '#.*$', '').Trim()
                if ([string]::IsNullOrEmpty($cl)) { continue }
                $am = [regex]::Match($cl, '^(?i)ARG\s+([A-Za-z_][A-Za-z0-9_]*)(?:=(.*))?$')
                if ($am.Success) {
                    if (-not $sbomInStage) {
                        $av = $am.Groups[2].Value.Trim()
                        if ($av.Length -ge 2 -and (($av.StartsWith('"') -and $av.EndsWith('"')) -or ($av.StartsWith("'") -and $av.EndsWith("'")))) {
                            $av = $av.Substring(1, $av.Length - 2)
                        }
                        $sbomDockerArgs[$am.Groups[1].Value] = if ($am.Groups[2].Success) { $av } else { '' }
                    }
                    continue
                }
                $fm = [regex]::Match($cl, '^(?i)FROM\s+(?:--\S+\s+)*([^\s]+)(?:\s+(?i)AS\s+([^\s]+))?')
                if ($fm.Success) {
                    $sbomInStage = $true
                    $img = Expand-DepsDockerArgValue -Value $fm.Groups[1].Value -ArgDefs $sbomDockerArgs
                    $al = $fm.Groups[2].Value
                    if (-not $img.Equals('scratch', [StringComparison]::OrdinalIgnoreCase) -and -not $aliases.Contains($img)) {
                        if ($img -match '(?<!\$)\$\{?[A-Za-z_][A-Za-z0-9_]*') {
                            $unresolvedDockerBases.Add($img)
                            $leaf = ((($img -split '/')[-1]) -replace '[^A-Za-z0-9._-]', '_')
                            Add-SbomComponent -Components $components -SeenKeys $seenKeys -Type 'container' -Name $img -Version 'unresolved' -Purl "pkg:oci/$leaf@unresolved" -Stack 'docker-infra' -SourceFile 'Dockerfile'
                        } else {
                            $imgName = $img
                            $imgTag = 'latest'
                            $atIdx = $img.IndexOf('@')
                            if ($atIdx -gt 0) {
                                $imgName = $img.Substring(0, $atIdx)
                                $imgTag = $img.Substring($atIdx + 1)
                            } else {
                                $lastSlash = $img.LastIndexOf('/')
                                $colonIdx = $img.IndexOf(':', [Math]::Max(0, $lastSlash))
                                if ($colonIdx -gt 0) {
                                    $imgName = $img.Substring(0, $colonIdx)
                                    $imgTag = $img.Substring($colonIdx + 1)
                                }
                            }
                            $leaf = ($imgName -split '/')[-1]
                            $purl = "pkg:oci/$leaf@$imgTag"
                            Add-SbomComponent -Components $components -SeenKeys $seenKeys -Type 'container' -Name $imgName -Version $imgTag -Purl $purl -Stack 'docker-infra' -SourceFile 'Dockerfile'
                        }
                    }
                    if (-not [string]::IsNullOrWhiteSpace($al)) { $null = $aliases.Add($al) }
                }
            }
            if ($unresolvedDockerBases.Count -gt 0) { $complete = $false }
        }

        # 6. rust-service
        $cargoPath = Join-Path $root 'Cargo.toml'
        if ([IO.File]::Exists($cargoPath)) {
            $cargoLines = ([IO.File]::ReadAllText($cargoPath, $script:DepsUtf8) -replace "`r`n", "`n") -split "`n"
            $inSec = $false
            foreach ($cl in $cargoLines) {
                $tl = ($cl -replace '#.*$', '').Trim()
                if ([string]::IsNullOrEmpty($tl)) { continue }
                if ($tl -match '^\[([^\]]+)\]$') {
                    $s = $Matches[1].Trim().ToLowerInvariant()
                    $inSec = ($s -in @('dependencies', 'dev-dependencies', 'build-dependencies', 'workspace.dependencies'))
                    continue
                }
                if ($inSec -and $tl -match '^([A-Za-z0-9_.-]+)\s*=\s*["'']([^"'']+)["'']') {
                    $cn = $Matches[1]
                    $cv = ConvertTo-SbomCleanVersion $Matches[2]
                    Add-SbomComponent -Components $components -SeenKeys $seenKeys -Type 'library' -Name $cn -Version $cv -Purl "pkg:cargo/$cn@$cv" -Stack 'rust-service' -SourceFile 'Cargo.toml'
                } elseif ($inSec -and $tl -match '^([A-Za-z0-9_.-]+)\s*=\s*\{.*\bversion\s*=\s*["'']([^"'']+)["'']') {
                    $cn = $Matches[1]
                    $cv = ConvertTo-SbomCleanVersion $Matches[2]
                    Add-SbomComponent -Components $components -SeenKeys $seenKeys -Type 'library' -Name $cn -Version $cv -Purl "pkg:cargo/$cn@$cv" -Stack 'rust-service' -SourceFile 'Cargo.toml'
                }
            }
        }

        # 7. dotnet-api
        $dotnetFiles = [Collections.Generic.List[object]]::new()
        foreach ($cf in @(Get-ChildItem -LiteralPath $root -Filter '*.csproj' -File -Recurse -Depth 3 -ErrorAction SilentlyContinue)) {
            $relParts = $cf.FullName.Substring($root.Length).TrimStart('\', '/') -split '[\\/]'
            if (-not ($relParts | Where-Object { $_ -in @('bin', 'obj', '.git', 'node_modules', '.worktrees') })) {
                $dotnetFiles.Add([pscustomobject]@{ Rel = ($relParts -join '/'); Full = $cf.FullName })
            }
        }
        $dpp = Join-Path $root 'Directory.Packages.props'
        if ([IO.File]::Exists($dpp)) { $dotnetFiles.Add([pscustomobject]@{ Rel = 'Directory.Packages.props'; Full = $dpp }) }
        foreach ($dfItem in $dotnetFiles) {
            $xmlText = [IO.File]::ReadAllText($dfItem.Full, $script:DepsUtf8)
            $nugetMatches = [regex]::Matches($xmlText, '<(?:PackageReference|PackageVersion)\b[^>]*\bInclude\s*=\s*["'']([^"'']+)["''][^>]*\bVersion\s*=\s*["'']([^"'']+)["'']', [Text.RegularExpressions.RegexOptions]::IgnoreCase)
            foreach ($m in $nugetMatches) {
                $nn = $m.Groups[1].Value.Trim()
                $nv = ConvertTo-SbomCleanVersion $m.Groups[2].Value
                Add-SbomComponent -Components $components -SeenKeys $seenKeys -Type 'library' -Name $nn -Version $nv -Purl "pkg:nuget/$nn@$nv" -Stack 'dotnet-api' -SourceFile $dfItem.Rel
            }
        }

        # 8. db-stack (compose.data.yaml)
        $dbComposePath = Join-Path $root 'compose.data.yaml'
        if ([IO.File]::Exists($dbComposePath)) {
            $dbLines = ([IO.File]::ReadAllText($dbComposePath, $script:DepsUtf8) -replace "`r`n", "`n") -split "`n"
            foreach ($dl in $dbLines) {
                $cl = ($dl -replace '#.*$', '').Trim()
                if ($cl -match '^(?i)image\s*:\s*["'']?([^\s"''#]+)["'']?$') {
                    $img = $Matches[1]
                    $imgName = $img
                    $imgTag = 'latest'
                    $lastSlash = $img.LastIndexOf('/')
                    $colonIdx = $img.IndexOf(':', [Math]::Max(0, $lastSlash))
                    if ($colonIdx -gt 0) {
                        $imgName = $img.Substring(0, $colonIdx)
                        $imgTag = $img.Substring($colonIdx + 1)
                    }
                    $leaf = ($imgName -split '/')[-1]
                    Add-SbomComponent -Components $components -SeenKeys $seenKeys -Type 'container' -Name $imgName -Version $imgTag -Purl "pkg:oci/$leaf@$imgTag" -Stack 'db-stack' -SourceFile 'compose.data.yaml'
                }
            }
        }
    }

    $sortedComponents = @($components | Sort-Object { $_['purl'] }, { $_['name'] }, { $_['version'] })
    if ([string]::IsNullOrWhiteSpace($projectUuid)) {
        $seedInput = "studio-sbom:${appName}:" + ((@($sortedComponents | ForEach-Object { $_['purl'] })) -join ',')
        $hash16 = [Security.Cryptography.SHA256]::HashData($script:DepsUtf8.GetBytes($seedInput))[0..15]
        $hash16[6] = ($hash16[6] -band 0x0F) -bor 0x40
        $hash16[8] = ($hash16[8] -band 0x3F) -bor 0x80
        $projectUuid = ([guid]::new([byte[]]$hash16)).ToString('D')
    }
    $ts = if ($null -ne $TimestampUtc) {
        $TimestampUtc.ToUniversalTime().ToString('o', [Globalization.CultureInfo]::InvariantCulture)
    } elseif (-not [string]::IsNullOrWhiteSpace($Timestamp)) {
        $Timestamp.Trim()
    } elseif (-not [string]::IsNullOrWhiteSpace($env:SOURCE_DATE_EPOCH)) {
        [long]$seconds = 0
        if ($env:SOURCE_DATE_EPOCH -notmatch '^[0-9]+$' -or
            -not [long]::TryParse($env:SOURCE_DATE_EPOCH, [ref]$seconds) -or $seconds -gt 253402300799) {
            throw 'DEPS_SOURCE_DATE_EPOCH_INVALID'
        }
        [DateTimeOffset]::FromUnixTimeSeconds($seconds).ToString('o', [Globalization.CultureInfo]::InvariantCulture)
    } else {
        $resolvedGitTs = $null
        if ([IO.Directory]::Exists((Join-Path $root '.git')) -or [IO.File]::Exists((Join-Path $root '.git'))) {
            $gitExe = Get-Command git -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
            if ($null -ne $gitExe) {
                $psiGit = [Diagnostics.ProcessStartInfo]::new($gitExe.Source)
                $psiGit.UseShellExecute = $false
                $psiGit.RedirectStandardOutput = $true
                $psiGit.RedirectStandardError = $true
                $psiGit.StandardOutputEncoding = $script:DepsUtf8
                $psiGit.StandardErrorEncoding = $script:DepsUtf8
                foreach ($k in @($psiGit.Environment.Keys)) {
                    if ($k.StartsWith('GIT_', [StringComparison]::OrdinalIgnoreCase)) { $null = $psiGit.Environment.Remove($k) }
                }
                $psiGit.Environment['GCM_INTERACTIVE'] = 'never'
                $psiGit.Environment['LC_ALL'] = 'C'
                foreach ($a in @('-C', $root, 'log', '-1', '--format=%cI', 'HEAD')) { $psiGit.ArgumentList.Add($a) }
                $procGit = [Diagnostics.Process]::Start($psiGit)
                try {
                    $gOutTask = $procGit.StandardOutput.ReadToEndAsync()
                    $gErrTask = $procGit.StandardError.ReadToEndAsync()
                    if ($procGit.WaitForExit(10000) -and $procGit.ExitCode -eq 0) {
                        if ([Threading.Tasks.Task]::WaitAll([Threading.Tasks.Task[]]@($gOutTask, $gErrTask), 2000)) {
                            $gOut = $gOutTask.Result
                            $null = $gErrTask.Result
                            $parsedDt = [DateTimeOffset]::MinValue
                            if ([DateTimeOffset]::TryParse($gOut.Trim(), [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::RoundtripKind, [ref]$parsedDt)) {
                                $resolvedGitTs = $parsedDt.ToUniversalTime().ToString('o', [Globalization.CultureInfo]::InvariantCulture)
                            }
                        }
                    } else {
                        try { if (-not $procGit.HasExited) { $procGit.Kill($true) } } catch {}
                    }
                } finally {
                    $procGit.Dispose()
                }
            }
        }
        if ($null -ne $resolvedGitTs) {
            $resolvedGitTs
        } else {
            [DateTimeOffset]::UnixEpoch.ToString('o', [Globalization.CultureInfo]::InvariantCulture)
        }
    }

    $sbomProps = [Collections.Generic.List[object]]::new()
    $sbomProps.Add([ordered]@{ name = 'studio:sbom-mode'; value = $Mode })
    $sbomProps.Add([ordered]@{ name = 'studio:resolution-complete'; value = $complete.ToString().ToLowerInvariant() })
    $sbomProps.Add([ordered]@{ name = 'studio:spdx-license-guard'; value = $auditRes.spdxLicenseGuard.status })
    if ($unresolvedDockerBases.Count -gt 0) {
        $sbomProps.Add([ordered]@{ name = 'studio:docker-unresolved-base-image'; value = (@($unresolvedDockerBases | Select-Object -Unique) -join ',') })
    }
    $bom = [ordered]@{
        bomFormat    = 'CycloneDX'
        specVersion  = '1.5'
        serialNumber = "urn:uuid:$projectUuid"
        version      = 1
        metadata     = [ordered]@{
            timestamp = $ts
            properties = @($sbomProps)
            component = [ordered]@{
                type      = 'application'
                name      = $appName
                'bom-ref' = "app:$appName"
            }
            tools     = @(
                [ordered]@{ vendor = 'Studio OS V3'; name = 'df-deps-sbom'; version = '1.0.0' }
            )
        }
        components   = $sortedComponents
    }

    $bomJson = (($bom | ConvertTo-Json -Depth 12) -replace "`r`n", "`n").TrimEnd() + "`n"
    $bomBytes = $script:DepsUtf8.GetBytes($bomJson)
    $sbomSha256 = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($bomBytes)).ToLowerInvariant()

    $writtenPath = $null
    if (-not [string]::IsNullOrWhiteSpace($OutPath)) {
        $resolvedOut = Assert-KbLocalPath -Path $OutPath -MustExist $false
        $outDir = Split-Path -Parent $resolvedOut
        if (-not [string]::IsNullOrWhiteSpace($outDir) -and -not [IO.Directory]::Exists($outDir)) {
            [void][IO.Directory]::CreateDirectory($outDir)
        }
        $tmpFile = "$resolvedOut.tmp.$([guid]::NewGuid().ToString('N'))"
        try {
            [IO.File]::WriteAllBytes($tmpFile, $bomBytes)
            [IO.File]::Move($tmpFile, $resolvedOut, $true)
        } catch {
            if ([IO.File]::Exists($tmpFile)) { [IO.File]::Delete($tmpFile) }
            throw
        }
        $writtenPath = $resolvedOut
    }

    return [pscustomobject][ordered]@{
        schemaVersion  = 1
        status         = 'pass'
        mode           = $Mode
        complete       = $complete
        spdxLicenseGuard = $auditRes.spdxLicenseGuard
        bomFormat      = 'CycloneDX'
        specVersion    = '1.5'
        projectRoot    = $root
        detectedStacks = @($auditRes.detectedStacks)
        componentCount = $sortedComponents.Count
        outPath        = $writtenPath
        sbomSha256     = $sbomSha256
        sbom           = $bom
    }
}

function ConvertTo-SarifRelativeUri {
    param([AllowNull()][string]$RawFile)
    if ([string]::IsNullOrWhiteSpace($RawFile)) { return 'repository-root' }
    $norm = ($RawFile.Trim().Replace('\', '/') -replace '^\./', '')
    if ($norm -match '^[A-Za-z]:/' -or $norm.StartsWith('//') -or $norm.StartsWith('/')) {
        $leaf = [IO.Path]::GetFileName($norm)
        return $(if ([string]::IsNullOrWhiteSpace($leaf)) { 'redacted-host-path' } else { $leaf })
    }
    return $norm
}

function Remove-SarifHostPaths {
    param([AllowNull()][string]$Text)
    if ([string]::IsNullOrWhiteSpace($Text)) { return '' }
    $clean = $Text -replace '[A-Za-z]:[\\/][^\s"''\)\]]+', '<redacted-host-path>'
    $clean = $clean -replace '\\\\[^\\\s]+\\[^\s"''\)\]]+', '<redacted-unc-path>'
    $clean = $clean -replace '(?<![A-Za-z0-9:/])/(?:Users|home|var|tmp|mnt)/[^\s"''\)\]]+', '<redacted-host-path>'
    return $clean
}

function ConvertTo-DfSarifReport {
    <#
    .SYNOPSIS
    Converts Invoke-DfDepsAudit findings into SARIF 2.1.0 L2 JSON with zero host-path leakage.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][object]$AuditResult,
        [string]$OutPath,
        [string]$ToolVersion = '1.0.0'
    )

    $rulesMap = [ordered]@{}
    $results = [Collections.Generic.List[object]]::new()
    $rawFindings = @()
    if ($AuditResult.PSObject.Properties['findings'] -and $null -ne $AuditResult.findings) {
        $rawFindings = @($AuditResult.findings)
    } elseif ($AuditResult -is [System.Collections.IDictionary] -and $AuditResult.Contains('findings')) {
        $rawFindings = @($AuditResult['findings'])
    }

    foreach ($f in $rawFindings) {
        $code = if ($f -is [System.Collections.IDictionary]) { [string]$f['code'] } else { [string]$f.code }
        if ([string]::IsNullOrWhiteSpace($code)) { $code = 'DEPS_AUDIT_FINDING' }
        $rawSev = if ($f -is [System.Collections.IDictionary]) { [string]$f['severity'] } else { [string]$f.severity }
        $sarifLevel = switch ($rawSev.Trim().ToLowerInvariant()) {
            'error' { 'error' }
            'warning' { 'warning' }
            default { 'note' }
        }
        $stack = if ($f -is [System.Collections.IDictionary]) { [string]$f['stack'] } else { [string]$f.stack }
        $rawFile = if ($f -is [System.Collections.IDictionary]) { [string]$f['file'] } else { [string]$f.file }
        $rawMsg = if ($f -is [System.Collections.IDictionary]) { [string]$f['message'] } else { [string]$f.message }

        $relUri = ConvertTo-SarifRelativeUri -RawFile $rawFile
        $safeMsg = Remove-SarifHostPaths -Text $rawMsg

        if (-not $rulesMap.Contains($code)) {
            $rulesMap[$code] = [ordered]@{
                id                   = $code
                name                 = $code
                shortDescription     = [ordered]@{ text = $safeMsg }
                defaultConfiguration = [ordered]@{ level = $sarifLevel }
                properties           = [ordered]@{
                    tags  = @('security', 'supply-chain', 'deps-audit')
                    stack = $(if ([string]::IsNullOrWhiteSpace($stack)) { 'general' } else { $stack })
                }
            }
        }

        $fpBytes = $script:DepsUtf8.GetBytes("${code}|${relUri}|${safeMsg}")
        $fpHash = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($fpBytes)).ToLowerInvariant().Substring(0, 16)

        $results.Add([ordered]@{
            ruleId              = $code
            level               = $sarifLevel
            message             = [ordered]@{ text = $safeMsg }
            locations           = @(
                [ordered]@{
                    physicalLocation = [ordered]@{
                        artifactLocation = [ordered]@{
                            uri       = $relUri
                            uriBaseId = '%SRCROOT%'
                        }
                    }
                }
            )
            partialFingerprints = [ordered]@{
                primaryLocationLineHash = $fpHash
            }
        })
    }

    $auditStatus = if ($AuditResult -is [System.Collections.IDictionary]) { [string]$AuditResult['status'] } else { [string]$AuditResult.status }
    $sarifObj = [ordered]@{
        '$schema' = 'https://json.schemastore.org/sarif-2.1.0.json'
        version   = '2.1.0'
        runs      = @(
            [ordered]@{
                tool        = [ordered]@{
                    driver = [ordered]@{
                        name           = 'df-deps-audit'
                        version        = $ToolVersion
                        informationUri = 'urn:studio-os:df-deps-audit'
                        rules          = @($rulesMap.Values)
                    }
                }
                invocations = @(
                    [ordered]@{
                        executionSuccessful = ($auditStatus -ne 'runtime_error')
                        exitCode            = $(if ($auditStatus -ceq 'fail') { 1 } else { 0 })
                    }
                )
                results     = @($results)
            }
        )
    }

    $sarifJson = (($sarifObj | ConvertTo-Json -Depth 16) -replace "`r`n", "`n").TrimEnd() + "`n"
    $sarifBytes = $script:DepsUtf8.GetBytes($sarifJson)
    $sarifSha256 = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($sarifBytes)).ToLowerInvariant()

    $writtenPath = $null
    if (-not [string]::IsNullOrWhiteSpace($OutPath)) {
        $resolvedOut = Assert-KbLocalPath -Path $OutPath -MustExist $false
        $outDir = Split-Path -Parent $resolvedOut
        if (-not [string]::IsNullOrWhiteSpace($outDir) -and -not [IO.Directory]::Exists($outDir)) {
            [void][IO.Directory]::CreateDirectory($outDir)
        }
        $tmpFile = "$resolvedOut.tmp.$([guid]::NewGuid().ToString('N'))"
        try {
            [IO.File]::WriteAllBytes($tmpFile, $sarifBytes)
            [IO.File]::Move($tmpFile, $resolvedOut, $true)
        } catch {
            if ([IO.File]::Exists($tmpFile)) { [IO.File]::Delete($tmpFile) }
            throw
        }
        $writtenPath = $resolvedOut
    }

    return [pscustomobject][ordered]@{
        schemaVersion = 1
        format        = 'sarif-2.1.0'
        level         = 'L2'
        findingCount  = $results.Count
        ruleCount     = $rulesMap.Count
        outPath       = $writtenPath
        sarifSha256   = $sarifSha256
        sarif         = $sarifObj
    }
}

Export-ModuleMember -Function @('Invoke-DfDepsAudit', 'New-DfSbom', 'ConvertTo-DfSarifReport')
