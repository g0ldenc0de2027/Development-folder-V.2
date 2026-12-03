#Requires -Version 7.6
Set-StrictMode -Version Latest

Import-Module (Join-Path $PSScriptRoot 'KbIndex.psm1') -Force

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

function Invoke-DfDepsAudit {
    <#
    .SYNOPSIS
    Runs offline supply-chain quarantine, lockfile, and pinning checks across all 5 Studio stack profiles.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ProjectRoot,
        [ValidateSet('C1', 'C2', 'C3')][string]$Tier
    )

    $root = Assert-KbLocalPath -Path $ProjectRoot -MustExist $true
    if (-not [IO.Directory]::Exists($root)) { throw 'DEPS_PROJECT_ROOT_NOT_DIR' }

    $effectiveTier = if (-not [string]::IsNullOrWhiteSpace($Tier)) { $Tier } else { 'C2' }
    $etalonPath = Join-Path $root '.etalon.json'
    if ([IO.File]::Exists($etalonPath)) {
        try {
            $etalon = [IO.File]::ReadAllText($etalonPath, $script:DepsUtf8) | ConvertFrom-Json -AsHashtable
            if ([string]::IsNullOrWhiteSpace($Tier) -and $etalon.ContainsKey('tier') -and ($etalon['tier'] -cin @('C1', 'C2', 'C3'))) {
                $effectiveTier = [string]$etalon['tier']
            }
        } catch {}
    }

    $lockSeverity = if ($effectiveTier -ceq 'C3') { 'error' } else { 'warning' }
    $misePresent = [IO.File]::Exists((Join-Path $root 'mise.toml'))
    $detectedStacks = [Collections.Generic.List[string]]::new()
    $findings = [Collections.Generic.List[object]]::new()

    # 1. ts-web
    $pkgPath = Join-Path $root 'package.json'
    if ([IO.File]::Exists($pkgPath)) {
        $detectedStacks.Add('ts-web')
        $hasLock = @('pnpm-lock.yaml', 'package-lock.json', 'yarn.lock', 'bun.lock', 'bun.lockb') |
            Where-Object { [IO.File]::Exists((Join-Path $root $_)) } |
            Select-Object -First 1
        if (-not $hasLock) {
            Add-DepsFinding -Findings $findings -Severity $lockSeverity -Code 'DEPS_TS_LOCKFILE_MISSING' -Stack 'ts-web' -File 'package.json' -Message 'Missing Node/pnpm/npm/yarn lockfile.'
        }

        $npmrcPath = Join-Path $root '.npmrc'
        if (-not [IO.File]::Exists($npmrcPath)) {
            Add-DepsFinding -Findings $findings -Severity 'error' -Code 'DEPS_NPMRC_QUARANTINE_MISSING' -Stack 'ts-web' -File '.npmrc' -Message 'Missing .npmrc with 7-day release quarantine (minimum-release-age=10080).'
            Add-DepsFinding -Findings $findings -Severity 'error' -Code 'DEPS_NPMRC_SAVE_EXACT_MISSING' -Stack 'ts-web' -File '.npmrc' -Message 'Missing .npmrc with save-exact=true.'
        } else {
            $npmrcLines = ([IO.File]::ReadAllText($npmrcPath, $script:DepsUtf8) -replace "`r`n", "`n") -split "`n"
            $lastReleaseAgeRaw = $null
            $lastSaveExactRaw = $null
            foreach ($rawLine in $npmrcLines) {
                $trimmedLine = $rawLine.Trim()
                if ([string]::IsNullOrEmpty($trimmedLine) -or $trimmedLine.StartsWith('#') -or $trimmedLine.StartsWith(';')) { continue }
                if ($trimmedLine -match '^(?i)minimum-release-age\s*=\s*(.+?)\s*(?:[#;].*)?$') {
                    $lastReleaseAgeRaw = $Matches[1].Trim()
                } elseif ($trimmedLine -match '^(?i)save-exact\s*=\s*(.+?)\s*(?:[#;].*)?$') {
                    $lastSaveExactRaw = $Matches[1].Trim()
                }
            }
            [int]$parsedReleaseAge = 0
            $hasValidReleaseAge = ($null -ne $lastReleaseAgeRaw) -and [int]::TryParse($lastReleaseAgeRaw, [ref]$parsedReleaseAge) -and ($parsedReleaseAge -ge 10080)
            if (-not $hasValidReleaseAge) {
                Add-DepsFinding -Findings $findings -Severity 'error' -Code 'DEPS_NPMRC_QUARANTINE_MISSING' -Stack 'ts-web' -File '.npmrc' -Message '.npmrc must set minimum-release-age>=10080 (7 days).'
            }
            if ($null -eq $lastSaveExactRaw -or -not $lastSaveExactRaw.Equals('true', [StringComparison]::OrdinalIgnoreCase)) {
                Add-DepsFinding -Findings $findings -Severity 'error' -Code 'DEPS_NPMRC_SAVE_EXACT_MISSING' -Stack 'ts-web' -File '.npmrc' -Message '.npmrc must enable save-exact=true.'
            }
        }

        try {
            $pkg = [IO.File]::ReadAllText($pkgPath, $script:DepsUtf8) | ConvertFrom-Json -AsHashtable
            foreach ($depSec in @('dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies')) {
                if ($pkg.ContainsKey($depSec) -and ($pkg[$depSec] -is [Collections.IDictionary])) {
                    foreach ($entry in $pkg[$depSec].GetEnumerator()) {
                        $ver = ([string]$entry.Value).Trim()
                        if ([string]::IsNullOrEmpty($ver) -or ($ver -in @('*', 'latest', 'next', 'canary'))) {
                            Add-DepsFinding -Findings $findings -Severity 'error' -Code 'DEPS_TS_UNPINNED_VERSION' -Stack 'ts-web' -File 'package.json' -Message "Unpinned dependency '$($entry.Key)': '$ver'."
                        } elseif ($effectiveTier -ceq 'C3' -and $ver -match '^[\^~]') {
                            Add-DepsFinding -Findings $findings -Severity 'warning' -Code 'DEPS_TS_FLOATING_RANGE' -Stack 'ts-web' -File 'package.json' -Message "Floating semver range under tier C3 for '$($entry.Key)': '$ver'."
                        }
                    }
                }
            }
        } catch {
            Add-DepsFinding -Findings $findings -Severity 'error' -Code 'DEPS_TS_INVALID_PACKAGE_JSON' -Stack 'ts-web' -File 'package.json' -Message 'Invalid JSON in package.json.'
        }
    }

    # 2. py-api
    $pyPath = Join-Path $root 'pyproject.toml'
    if ([IO.File]::Exists($pyPath)) {
        $detectedStacks.Add('py-api')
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
        $lastUser = ''

        foreach ($rawLine in $dockLines) {
            $line = ($rawLine -replace '#.*$', '').Trim()
            if ([string]::IsNullOrEmpty($line)) { continue }
            $fromMatch = [regex]::Match($line, '^(?i)FROM\s+(?:--\S+\s+)*([^\s]+)(?:\s+(?i)AS\s+([^\s]+))?')
            if ($fromMatch.Success) {
                $lastUser = ''
                $img = $fromMatch.Groups[1].Value
                $alias = $fromMatch.Groups[2].Value
                $leafImg = ($img -split '/')[-1]
                if (-not ($img.Equals('scratch', [StringComparison]::OrdinalIgnoreCase)) -and
                    -not $stageAliases.Contains($img) -and
                    -not $img.StartsWith('${')) {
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
                $lastUser = $userMatch.Groups[1].Value
            }
        }

        if ([string]::IsNullOrWhiteSpace($lastUser) -or ($lastUser -match '^(?i)(root|0)(:.*)?$')) {
            Add-DepsFinding -Findings $findings -Severity 'error' -Code 'DEPS_DOCKER_ROOT_USER' -Stack 'docker-infra' -File 'Dockerfile' -Message 'Dockerfile must drop privileges to a non-root USER.'
        }
        if (-not [IO.File]::Exists((Join-Path $root '.dockerignore'))) {
            Add-DepsFinding -Findings $findings -Severity 'warning' -Code 'DEPS_DOCKER_IGNORE_MISSING' -Stack 'docker-infra' -File '.dockerignore' -Message 'Missing .dockerignore alongside Dockerfile.'
        }
    }

    $errCount = @($findings | Where-Object { $_['severity'] -ceq 'error' }).Count
    $warnCount = @($findings | Where-Object { $_['severity'] -ceq 'warning' }).Count
    $infoCount = @($findings | Where-Object { $_['severity'] -ceq 'info' }).Count
    $status = if ($errCount -gt 0) { 'fail' } elseif ($warnCount -gt 0) { 'warn' } else { 'pass' }

    return [pscustomobject][ordered]@{
        schemaVersion  = 1
        status         = $status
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

Export-ModuleMember -Function @('Invoke-DfDepsAudit')
