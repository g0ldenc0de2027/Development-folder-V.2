#Requires -Version 7.6
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$script:SpecUtf8 = [Text.UTF8Encoding]::new($false, $true)

$script:PrimaryLifecycleStates = @(
    'INTAKE',
    'DISCOVERY',
    'SCOPE_BASELINE',
    'SPEC_READY',
    'DESIGN_READY',
    'DELIVERY_READY',
    'IMPLEMENTING',
    'VERIFIED',
    'UAT',
    'RELEASE_READY',
    'RELEASED',
    'HANDED_OVER',
    'SUPPORTED',
    'RETIRED'
)

$script:ExceptionLifecycleStates = @(
    'BLOCKED',
    'REWORK',
    'CHANGE_REVIEW',
    'REJECTED'
)

$script:HumanGatesByTargetState = [ordered]@{
    SPEC_READY = 'G4'
    VERIFIED   = 'Merge'
    UAT        = 'G6'
}

$script:RiskProfileCatalog = [ordered]@{
    Lite     = [ordered]@{
        description       = 'Low-risk internal tool or prototype without PII, payments, or external contractual SLA'
        requiredArtifacts = @('spec/spec.md')
        requireGherkin    = $false
        requireTraceTests = $false
        requireEarsStrict = $false
    }
    Standard = [ordered]@{
        description       = 'Production service or commercial project with external users and acceptance verification'
        requiredArtifacts = @('spec/spec.md', 'spec/acceptance', 'plan/traceability.csv', 'intake/assumptions.md')
        requireGherkin    = $true
        requireTraceTests = $true
        requireEarsStrict = $false
    }
    Full     = [ordered]@{
        description       = 'High-risk system (PII/152-FZ, finance/payments, external integrations, contractual SLA)'
        requiredArtifacts = @('spec/spec.md', 'spec/acceptance', 'plan/traceability.csv', 'intake/assumptions.md', 'docs/adr', 'plan/risks.md', 'runbooks')
        requireGherkin    = $true
        requireTraceTests = $true
        requireEarsStrict = $true
    }
}

function Assert-SpecLocalPath {
    param(
        [Parameter(Mandatory)][string]$Path,
        [bool]$MustExist = $false
    )
    if ([string]::IsNullOrWhiteSpace($Path) -or $Path -match '^[\\/]{2}' -or $Path -match '^\\\\\?\\') {
        throw 'SPEC_INVALID_PATH'
    }
    $fullPath = [IO.Path]::GetFullPath($Path)
    if ($fullPath -notmatch '\A[A-Za-z]:[\\/]' -or -not [IO.Path]::IsPathFullyQualified($fullPath)) {
        throw 'SPEC_INVALID_PATH'
    }
    $vol = [IO.Path]::GetPathRoot($fullPath)
    if (-not [IO.Directory]::Exists($vol)) { throw 'SPEC_ROOT_UNAVAILABLE' }

    $cursor = $vol
    foreach ($part in $fullPath.Substring($vol.Length).Split([IO.Path]::DirectorySeparatorChar, [StringSplitOptions]::RemoveEmptyEntries)) {
        $cursor = [IO.Path]::Combine($cursor, $part)
        try {
            $attr = [IO.File]::GetAttributes($cursor)
        } catch [IO.FileNotFoundException], [IO.DirectoryNotFoundException] {
            if ($MustExist -and $cursor.Equals($fullPath, [StringComparison]::OrdinalIgnoreCase)) {
                throw 'SPEC_PATH_MISSING'
            }
            continue
        }
        if (($attr -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
            throw 'SPEC_REPARSE_POINT'
        }
    }
    if ($MustExist -and -not (Test-Path -LiteralPath $fullPath)) {
        throw 'SPEC_PATH_MISSING'
    }
    return $fullPath
}

function Resolve-SpecScopedPath {
    param(
        [Parameter(Mandatory)][string]$ProjectRoot,
        [Parameter(Mandatory)][string]$RelativePath
    )

    if ([string]::IsNullOrWhiteSpace($RelativePath)) {
        throw 'SPEC_PATH_OUTSIDE_ROOT'
    }
    $cleanRel = $RelativePath.Trim()
    if ($cleanRel -match '^[\\/]{2}' -or $cleanRel -match '^\\\\\?\\' -or [IO.Path]::IsPathRooted($cleanRel)) {
        throw 'SPEC_PATH_OUTSIDE_ROOT'
    }

    $rootFull = Assert-SpecLocalPath -Path $ProjectRoot -MustExist $true
    $combined = [IO.Path]::GetFullPath($cleanRel, $rootFull)
    $rootNorm = $rootFull.TrimEnd([IO.Path]::DirectorySeparatorChar, [IO.Path]::AltDirectorySeparatorChar) + [IO.Path]::DirectorySeparatorChar
    $candDirCheck = $combined.TrimEnd([IO.Path]::DirectorySeparatorChar, [IO.Path]::AltDirectorySeparatorChar) + [IO.Path]::DirectorySeparatorChar
    if (-not ($combined.Equals($rootFull, [StringComparison]::OrdinalIgnoreCase) -or $candDirCheck.StartsWith($rootNorm, [StringComparison]::OrdinalIgnoreCase))) {
        throw 'SPEC_PATH_OUTSIDE_ROOT'
    }

    $null = Assert-SpecLocalPath -Path $combined -MustExist $false
    $relOut = [IO.Path]::GetRelativePath($rootFull, $combined).Replace('\', '/')
    return [pscustomobject]@{
        RootFull = $rootFull
        FullPath = $combined
        RelPath  = $relOut
    }
}

function Invoke-SpecCleanGit {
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
    $psi.StandardOutputEncoding = $script:SpecUtf8
    $psi.StandardErrorEncoding = $script:SpecUtf8
    foreach ($k in @($psi.Environment.Keys)) {
        if ($k.StartsWith('GIT_', [StringComparison]::OrdinalIgnoreCase)) {
            $null = $psi.Environment.Remove($k)
        }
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

function Get-DfLifecycleStates {
    <#
    .SYNOPSIS
    Returns canonical Studio OS lifecycle states, transitions, mandatory human gates, and risk profiles.
    #>
    [CmdletBinding()]
    param()

    $transitions = [ordered]@{}
    $activeRecoveryTargets = @(
        'INTAKE', 'DISCOVERY', 'SCOPE_BASELINE', 'SPEC_READY', 'DESIGN_READY',
        'DELIVERY_READY', 'IMPLEMENTING', 'VERIFIED', 'UAT', 'RELEASE_READY'
    )

    for ($i = 0; $i -lt $script:PrimaryLifecycleStates.Count; $i++) {
        $st = $script:PrimaryLifecycleStates[$i]
        $nextList = [Collections.Generic.List[string]]::new()
        if ($i + 1 -lt $script:PrimaryLifecycleStates.Count) {
            $nextList.Add($script:PrimaryLifecycleStates[$i + 1])
        }
        if ($st -cne 'RETIRED') {
            $nextList.Add('BLOCKED')
            $nextList.Add('CHANGE_REVIEW')
            $nextList.Add('REJECTED')
            if ($st -in @('SPEC_READY', 'DESIGN_READY', 'DELIVERY_READY', 'IMPLEMENTING', 'VERIFIED', 'UAT', 'RELEASE_READY')) {
                $nextList.Add('REWORK')
            }
            if ($st -in @('RELEASED', 'HANDED_OVER', 'SUPPORTED')) {
                $nextList.Add('RETIRED')
            }
        }
        $transitions[$st] = @($nextList | Select-Object -Unique)
    }

    $transitions['BLOCKED'] = @($activeRecoveryTargets + @('REJECTED', 'RETIRED'))
    $transitions['REWORK'] = @('DISCOVERY', 'SCOPE_BASELINE', 'SPEC_READY', 'DESIGN_READY', 'DELIVERY_READY', 'IMPLEMENTING', 'BLOCKED', 'REJECTED')
    $transitions['CHANGE_REVIEW'] = @('SCOPE_BASELINE', 'SPEC_READY', 'DESIGN_READY', 'DELIVERY_READY', 'IMPLEMENTING', 'BLOCKED', 'REJECTED')
    $transitions['REJECTED'] = @('INTAKE', 'RETIRED')

    return [pscustomobject][ordered]@{
        schemaVersion    = 1
        primaryStates    = @($script:PrimaryLifecycleStates)
        exceptionStates  = @($script:ExceptionLifecycleStates)
        humanGates       = $script:HumanGatesByTargetState
        transitions      = $transitions
        riskTriggers     = @('pii_152fz', 'payments_finance', 'external_integrations', 'production_sla', 'contractual_acceptance')
        riskProfiles     = $script:RiskProfileCatalog
    }
}

function Strip-MarkdownCodeFences {
    param([Parameter(Mandatory)][string]$Content)

    $lines = ($Content -replace "`r`n", "`n") -split "`n"
    $out = [Collections.Generic.List[string]]::new($lines.Length)
    $inFence = $false
    foreach ($line in $lines) {
        if ($line -match '^\s*```') {
            $inFence = -not $inFence
            $out.Add('')
            continue
        }
        if ($inFence) {
            $out.Add('')
        } else {
            $out.Add($line)
        }
    }
    return @($out)
}

function Normalize-SpecPriority {
    param([AllowEmptyString()][string]$Raw)
    if ([string]::IsNullOrWhiteSpace($Raw)) { return '' }
    $trim = $Raw.Trim()
    if ($trim -match '^(P[0-3])\b') {
        return $Matches[1].ToUpperInvariant()
    }
    if ($trim -match '^(Must|Should|Could|Won''t|Wont)\b') {
        $m = $Matches[1].ToLowerInvariant()
        switch ($m) {
            'must'   { return 'Must' }
            'should' { return 'Should' }
            'could'  { return 'Could' }
            "won't"  { return "Won't" }
            'wont'   { return "Won't" }
        }
    }
    return $trim
}

function Test-SpecPriorityIsP0 {
    param([AllowEmptyString()][string]$Priority)
    return ($Priority -ceq 'P0' -or $Priority -ceq 'Must')
}

function Test-SpecStructuredNa {
    param([AllowEmptyString()][string]$Value)
    if ([string]::IsNullOrWhiteSpace($Value)) { return $true }
    if ($Value -notmatch '(?<![A-Za-z0-9_])N/A(?![A-Za-z0-9_])') { return $true }
    return ($Value -match '(?:причина|обоснование|reason|rationale)\s*:' -or $Value -match 'N/A\s*\([^)]{3,}\)')
}

function Parse-SpecRequirements {
    param([Parameter(Mandatory)][string]$Content)

    $lines = @(Strip-MarkdownCodeFences -Content $Content)
    $reqs = [Collections.Generic.List[object]]::new()
    $duplicateIds = [Collections.Generic.List[string]]::new()
    $seenIds = [Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)

    $i = 0
    while ($i -lt $lines.Count) {
        $line = $lines[$i]
        if ($line -match '^\s*#{2,4}\s+((?:FR|US|NFR|SR|DR|CR|REQ)-\d+)\b(?:\s*(?:—|–|-|:)\s*(.+))?$') {
            $reqId = $Matches[1].ToUpperInvariant()
            $title = if ($Matches[2]) { $Matches[2].Trim() } else { '' }
            $i++
            $blockLines = [Collections.Generic.List[string]]::new()
            while ($i -lt $lines.Count -and $lines[$i] -notmatch '^\s*#{1,4}\s+') {
                $blockLines.Add($lines[$i])
                $i++
            }

            $fields = [ordered]@{
                priority    = ''
                description = ''
                acceptance  = ''
                owner       = ''
                source      = ''
                status      = ''
                evidence    = ''
            }
            $unstructuredNaFields = [Collections.Generic.List[string]]::new()
            $bodyParts = [Collections.Generic.List[string]]::new()
            foreach ($bl in $blockLines) {
                $bt = $bl.Trim()
                if (-not [string]::IsNullOrWhiteSpace($bt)) {
                    $bodyParts.Add($bt)
                }
                if ($bt -match '^(?:[-*]\s*)?(?:\*\*|__)?([A-Za-zА-Яа-яЁё0-9_ -]{2,40}?)(?:\*\*|__)?\s*:\s*(.+)$') {
                    $rawKey = $Matches[1].Trim().ToLowerInvariant() -replace '\s+', '_'
                    $val = ($Matches[2] -replace '^\*\*|\*\*$', '').Trim()
                    if (-not (Test-SpecStructuredNa -Value $val)) {
                        $unstructuredNaFields.Add($rawKey)
                    }
                    switch -Regex ($rawKey) {
                        '^(priority|приоритет|moscow)$' { $fields.priority = $val; break }
                        '^(description|описание|требование|statement|формулировка)$' { $fields.description = $val; break }
                        '^(acceptance|ac|критери[йи]_при[её]мки|при[её]мка|given_when_then)$' { $fields.acceptance = $val; break }
                        '^(owner|владелец|ответственный)$' { $fields.owner = $val; break }
                        '^(source|источник|цитата|origin)$' { $fields.source = $val; break }
                        '^(status|статус)$' { $fields.status = $val; break }
                        '^(evidence|ev_id|доказательство)$' { $fields.evidence = $val; break }
                    }
                }
            }
            if ([string]::IsNullOrWhiteSpace($fields.description) -and -not [string]::IsNullOrWhiteSpace($title)) {
                $fields.description = $title
            }
            if (-not $seenIds.Add($reqId)) {
                $duplicateIds.Add($reqId)
            }
            $reqs.Add([pscustomobject][ordered]@{
                id                 = $reqId
                kind               = 'card'
                title              = $title
                priority           = Normalize-SpecPriority $fields.priority
                rawPriority        = $fields.priority
                description        = $fields.description
                acceptance         = $fields.acceptance
                owner              = $fields.owner
                source             = $fields.source
                status             = $fields.status
                evidence           = $fields.evidence
                body               = ($bodyParts -join "`n")
                unstructuredNa     = @($unstructuredNaFields)
                lineNumber         = ($i - $blockLines.Count)
            })
            continue
        }

        if ($line -match '^\s*\|' -and ($i + 1) -lt $lines.Count -and $lines[$i + 1] -match '^\s*\|(?:\s*:?-+:?\s*\|)+\s*$') {
            $headers = @($line.Trim().Trim('|').Split('|') | ForEach-Object { $_.Trim().ToLowerInvariant() })
            $idCol = -1
            $prioCol = -1
            $descCol = -1
            $acCol = -1
            $ownerCol = -1
            $srcCol = -1
            $statusCol = -1
            for ($c = 0; $c -lt $headers.Count; $c++) {
                $h = $headers[$c]
                if ($idCol -lt 0 -and $h -match '^(id|req_id|код)$') { $idCol = $c }
                elseif ($prioCol -lt 0 -and $h -match 'приоритет|priority|moscow') { $prioCol = $c }
                elseif ($descCol -lt 0 -and $h -match 'требование|описание|requirement|description|название|title') { $descCol = $c }
                elseif ($acCol -lt 0 -and $h -match 'критери|при[её]мк|acceptance|\bac\b') { $acCol = $c }
                elseif ($ownerCol -lt 0 -and $h -match 'владелец|owner|ответствен') { $ownerCol = $c }
                elseif ($srcCol -lt 0 -and $h -match 'источник|source') { $srcCol = $c }
                elseif ($statusCol -lt 0 -and $h -match 'статус|status') { $statusCol = $c }
            }
            $i += 2
            while ($i -lt $lines.Count -and $lines[$i] -match '^\s*\|') {
                $cells = @($lines[$i].Trim().Trim('|').Split('|') | ForEach-Object { $_.Trim() })
                if ($idCol -ge 0 -and $idCol -lt $cells.Count) {
                    $cellId = $cells[$idCol]
                    if ($cellId -match '^((?:FR|US|NFR|SR|DR|CR|REQ)-\d+)$') {
                        $reqId = $Matches[1].ToUpperInvariant()
                        $rawPrio = if ($prioCol -ge 0 -and $prioCol -lt $cells.Count) { $cells[$prioCol] } else { '' }
                        $descVal = if ($descCol -ge 0 -and $descCol -lt $cells.Count) { $cells[$descCol] } else { '' }
                        $acVal = if ($acCol -ge 0 -and $acCol -lt $cells.Count) { $cells[$acCol] } else { '' }
                        $ownVal = if ($ownerCol -ge 0 -and $ownerCol -lt $cells.Count) { $cells[$ownerCol] } else { '' }
                        $srcVal = if ($srcCol -ge 0 -and $srcCol -lt $cells.Count) { $cells[$srcCol] } else { '' }
                        $stVal = if ($statusCol -ge 0 -and $statusCol -lt $cells.Count) { $cells[$statusCol] } else { '' }
                        $naBad = [Collections.Generic.List[string]]::new()
                        for ($cc = 0; $cc -lt $cells.Count; $cc++) {
                            if (-not (Test-SpecStructuredNa -Value $cells[$cc])) {
                                $naBad.Add($(if ($cc -lt $headers.Count) { $headers[$cc] } else { "col_$cc" }))
                            }
                        }
                        if (-not $seenIds.Add($reqId)) {
                            $duplicateIds.Add($reqId)
                        }
                        $reqs.Add([pscustomobject][ordered]@{
                            id                 = $reqId
                            kind               = 'table'
                            title              = $descVal
                            priority           = Normalize-SpecPriority $rawPrio
                            rawPriority        = $rawPrio
                            description        = $descVal
                            acceptance         = $acVal
                            owner              = $ownVal
                            source             = $srcVal
                            status             = $stVal
                            evidence           = ''
                            body               = ($cells -join ' | ')
                            unstructuredNa     = @($naBad)
                            lineNumber         = ($i + 1)
                        })
                    }
                }
                $i++
            }
            continue
        }
        $i++
    }

    return [pscustomobject]@{
        Requirements = @($reqs)
        DuplicateIds = @($duplicateIds | Select-Object -Unique)
    }
}

function Parse-SpecAssumptions {
    param([AllowEmptyString()][string]$Content)

    if ([string]::IsNullOrWhiteSpace($Content)) { return @() }
    $lines = @(Strip-MarkdownCodeFences -Content $Content)
    $items = [Collections.Generic.List[object]]::new()
    $seen = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)

    $i = 0
    while ($i -lt $lines.Count) {
        $line = $lines[$i]
        if ($line -match '^\s*(?:#{2,4}\s+|[-*]\s*(?:\*\*|__)?)(ASM-\d+)\b(.*)$') {
            $asmId = $Matches[1].ToUpperInvariant()
            $tail = $Matches[2]
            $block = [Collections.Generic.List[string]]::new()
            $block.Add($tail)
            $i++
            while ($i -lt $lines.Count -and $lines[$i] -notmatch '^\s*(?:#{1,4}\s+|[-*]\s*(?:\*\*|__)?ASM-\d+\b|\|)') {
                $block.Add($lines[$i])
                $i++
            }
            $joined = ($block -join "`n")
            $hasVerifyBy = ($joined -match '(?i)(verify_by|verify-by|проверить_до|проверить до|срок|deadline)\s*:?\s*\S+' -or $joined -match '\b20\d{2}-\d{2}-\d{2}\b|\bG[0-9]{1,2}\b')
            $hasOwner = ($joined -match '(?i)(owner|владелец|ответствен|assigned)\s*:?\s*\S+')
            $naBad = -not (Test-SpecStructuredNa -Value $joined)
            if ($seen.Add($asmId)) {
                $items.Add([pscustomobject][ordered]@{
                    id             = $asmId
                    hasVerifyBy    = $hasVerifyBy
                    hasOwner       = $hasOwner
                    unstructuredNa = $naBad
                })
            }
            continue
        }

        if ($line -match '^\s*\|' -and ($i + 1) -lt $lines.Count -and $lines[$i + 1] -match '^\s*\|(?:\s*:?-+:?\s*\|)+\s*$') {
            $headers = @($line.Trim().Trim('|').Split('|') | ForEach-Object { $_.Trim().ToLowerInvariant() })
            $idCol = -1
            $verifyCol = -1
            $ownerCol = -1
            for ($c = 0; $c -lt $headers.Count; $c++) {
                $h = $headers[$c]
                if ($idCol -lt 0 -and $h -match '^(id|asm_id|код)$') { $idCol = $c }
                elseif ($verifyCol -lt 0 -and $h -match 'verify|провер|срок|milestone|deadline|дата') { $verifyCol = $c }
                elseif ($ownerCol -lt 0 -and $h -match 'владелец|owner|ответствен') { $ownerCol = $c }
            }
            $i += 2
            while ($i -lt $lines.Count -and $lines[$i] -match '^\s*\|') {
                $cells = @($lines[$i].Trim().Trim('|').Split('|') | ForEach-Object { $_.Trim() })
                $rowJoin = ($cells -join ' | ')
                if ($idCol -ge 0 -and $idCol -lt $cells.Count -and $cells[$idCol] -match '^(ASM-\d+)$') {
                    $asmId = $Matches[1].ToUpperInvariant()
                    $vVal = if ($verifyCol -ge 0 -and $verifyCol -lt $cells.Count) { $cells[$verifyCol] } else { '' }
                    $oVal = if ($ownerCol -ge 0 -and $ownerCol -lt $cells.Count) { $cells[$ownerCol] } else { '' }
                    $hasVerifyBy = (-not [string]::IsNullOrWhiteSpace($vVal)) -or ($rowJoin -match '(?i)verify_by\s*:\s*\S+')
                    $hasOwner = (-not [string]::IsNullOrWhiteSpace($oVal))
                    $naBad = @($cells | Where-Object { -not (Test-SpecStructuredNa -Value $_) }).Count -gt 0
                    if ($seen.Add($asmId)) {
                        $items.Add([pscustomobject][ordered]@{
                            id             = $asmId
                            hasVerifyBy    = $hasVerifyBy
                            hasOwner       = $hasOwner
                            unstructuredNa = $naBad
                        })
                    }
                }
                $i++
            }
            continue
        }
        $i++
    }
    return @($items)
}

function Parse-SpecAcceptanceDirectory {
    param([AllowEmptyString()][string]$FullDir)

    $tags = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
    $featureFiles = 0
    $scenarioCount = 0
    $negativeScenarioCount = 0

    if (-not [string]::IsNullOrWhiteSpace($FullDir) -and [IO.Directory]::Exists($FullDir)) {
        $files = @(Get-ChildItem -LiteralPath $FullDir -Filter '*.feature' -Recurse -File | Sort-Object FullName)
        $featureFiles = $files.Count
        foreach ($f in $files) {
            $raw = ([IO.File]::ReadAllText($f.FullName, $script:SpecUtf8)) -replace "`r`n", "`n"
            foreach ($tm in [regex]::Matches($raw, '@((?:FR|US|NFR|SR|DR|CR|REQ)-\d+)\b', 'IgnoreCase')) {
                $null = $tags.Add($tm.Groups[1].Value.ToUpperInvariant())
            }
            $lines = $raw -split "`n"
            $pendingTags = ''
            foreach ($ln in $lines) {
                $tr = $ln.Trim()
                if ($tr.StartsWith('@', [StringComparison]::Ordinal)) {
                    $pendingTags = "$pendingTags $tr"
                    continue
                }
                if ($tr -match '^(?:Scenario Outline|Scenario|Структура сценария|Сценарий)\s*:') {
                    $scenarioCount++
                    $combined = "$pendingTags $tr"
                    if ($combined -match '(?i)@(?:negative|edge|boundary|error)\b|ошиб|отказ|невалид|запрещ|границ|пуст|нет прав|таймаут|error|invalid|denied|timeout|limit|empty|boundary|negative') {
                        $negativeScenarioCount++
                    }
                    $pendingTags = ''
                } elseif (-not [string]::IsNullOrWhiteSpace($tr) -and -not $tr.StartsWith('#', [StringComparison]::Ordinal)) {
                    $pendingTags = ''
                }
            }
        }
    }

    return [pscustomobject]@{
        FeatureFiles          = $featureFiles
        ScenarioCount         = $scenarioCount
        NegativeScenarioCount = $negativeScenarioCount
        Tags                  = $tags
    }
}

function New-SpecFinding {
    param(
        [Parameter(Mandatory)][ValidateSet('ERROR', 'WARN')][string]$Severity,
        [Parameter(Mandatory)][string]$Code,
        [AllowEmptyString()][string]$ReqId = '',
        [Parameter(Mandatory)][string]$Message
    )
    return [ordered]@{
        severity = $Severity
        code     = $Code
        reqId    = $ReqId
        message  = $Message
    }
}

function Invoke-DfSpecLint {
    <#
    .SYNOPSIS
    Validates SPEC.md (EARS, MoSCoW+RFC2119, requirement smells, N/A discipline), Gherkin tags, traceability.csv, and ASM- assumptions.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ProjectRoot,
        [string]$SpecPath = 'spec/spec.md',
        [string]$TraceabilityPath = 'plan/traceability.csv',
        [string]$AcceptanceDir = 'spec/acceptance',
        [string]$AssumptionsPath = 'intake/assumptions.md',
        [ValidateSet('Lite', 'Standard', 'Full')][string]$RiskProfile = 'Standard',
        [switch]$Strict
    )

    $specLoc = Resolve-SpecScopedPath -ProjectRoot $ProjectRoot -RelativePath $SpecPath
    $traceLoc = Resolve-SpecScopedPath -ProjectRoot $ProjectRoot -RelativePath $TraceabilityPath
    $accLoc = Resolve-SpecScopedPath -ProjectRoot $ProjectRoot -RelativePath $AcceptanceDir
    $asmLoc = Resolve-SpecScopedPath -ProjectRoot $ProjectRoot -RelativePath $AssumptionsPath

    $findings = [Collections.Generic.List[object]]::new()
    if (-not [IO.File]::Exists($specLoc.FullPath)) {
        $findings.Add((New-SpecFinding -Severity 'ERROR' -Code 'SPEC_MISSING_FILE' -Message "Spec file not found: $($specLoc.RelPath)"))
        return [pscustomobject][ordered]@{
            schemaVersion     = 1
            command           = 'gate -Spec'
            status            = 'fail'
            riskProfile       = $RiskProfile
            strict            = [bool]$Strict
            specPath          = $specLoc.RelPath
            traceabilityPath  = $traceLoc.RelPath
            acceptanceDir     = $accLoc.RelPath
            assumptionsPath   = $asmLoc.RelPath
            requirementCount  = 0
            p0Count           = 0
            errorCount        = 1
            warningCount      = 0
            findings          = @($findings)
        }
    }

    $specRaw = [IO.File]::ReadAllText($specLoc.FullPath, $script:SpecUtf8)
    $parsed = Parse-SpecRequirements -Content $specRaw
    $reqs = @($parsed.Requirements)

    foreach ($dupId in @($parsed.DuplicateIds)) {
        $findings.Add((New-SpecFinding -Severity 'ERROR' -Code 'SPEC_DUPLICATE_REQ_ID' -ReqId $dupId -Message "Duplicate requirement ID: $dupId"))
    }
    if ($reqs.Count -eq 0) {
        $findings.Add((New-SpecFinding -Severity 'ERROR' -Code 'SPEC_NO_REQUIREMENTS' -Message 'No requirements (FR/US/NFR/SR/DR/CR/REQ-NNN) found in spec'))
    }

    $validPriorities = @('P0', 'P1', 'P2', 'P3', 'Must', 'Should', 'Could', "Won't")
    $smellRegex = '(?i)(?:^|[\s,(;])(быстро|удобно|интуитивно|красиво|современно|надежно|надёжно|эффективно|гибко|просто|легко|масштабируемо|и т\.д\.|и т\.п\.|fast|user-friendly|intuitive|easy|simple|flexible|scalable|etc\.)(?=$|[\s.,;!?):])'
    $metricRegex = '(?i)\d+(?:[.,]\d+)?\s*(?:ms|мс|s|сек|sec|min|мин|%|rps|mb|мб|gb|гб|kb|кб|px|users|пользоват|раз|x|ч|h|d|д)\b|(?:<=|>=|<|>|≤|≥)\s*\d+'
    $earsRegex = '(?i)(?:\b(?:When|While|Where|If|SHALL|MUST)\b|Когда|Пока|При\s+наличии|Если|ДОЛЖ(?:ЕН|НА|НО|НЫ))'

    $p0Reqs = [Collections.Generic.List[object]]::new()
    $reqById = @{}

    foreach ($req in $reqs) {
        if (-not $reqById.ContainsKey($req.id)) {
            $reqById[$req.id] = $req
        }
        $prio = [string]$req.priority
        $isP0 = Test-SpecPriorityIsP0 $prio
        if ($isP0) { $p0Reqs.Add($req) }

        if ([string]::IsNullOrWhiteSpace($req.rawPriority) -or $prio -notin $validPriorities) {
            $findings.Add((New-SpecFinding -Severity 'ERROR' -Code 'SPEC_INVALID_PRIORITY' -ReqId $req.id -Message "Invalid or missing priority '$($req.rawPriority)' (expected P0..P3 or MoSCoW)"))
        }

        if ($isP0) {
            if ([string]::IsNullOrWhiteSpace($req.description)) {
                $findings.Add((New-SpecFinding -Severity 'ERROR' -Code 'SPEC_MISSING_FIELD' -ReqId $req.id -Message 'Missing required description on P0/Must requirement'))
            }
            if ([string]::IsNullOrWhiteSpace($req.acceptance)) {
                $findings.Add((New-SpecFinding -Severity 'ERROR' -Code 'SPEC_MISSING_FIELD' -ReqId $req.id -Message 'Missing acceptance criteria on P0/Must requirement'))
            }
            if ([string]::IsNullOrWhiteSpace($req.owner) -or [string]::IsNullOrWhiteSpace($req.source)) {
                $sev = if ($RiskProfile -ceq 'Lite') { 'WARN' } else { 'ERROR' }
                $findings.Add((New-SpecFinding -Severity $sev -Code 'SPEC_MISSING_FIELD' -ReqId $req.id -Message 'Missing owner or source reference on P0/Must requirement'))
            }
        }

        $combinedText = "$($req.description)`n$($req.acceptance)`n$($req.body)"
        if ($prio -ceq "Won't" -and $combinedText -cmatch '(?<!\b(?:НЕ|NOT)\s)\b(?:ДОЛЖЕН|ДОЛЖНА|ДОЛЖНО|ДОЛЖНЫ|MUST|SHALL)\b') {
            $findings.Add((New-SpecFinding -Severity 'ERROR' -Code 'SPEC_MOSCOW_RFC2119_CONFLICT' -ReqId $req.id -Message "MoSCoW Won't conflicts with normative MUST/SHALL/ДОЛЖЕН"))
        }

        if (@($req.unstructuredNa).Count -gt 0 -or (-not (Test-SpecStructuredNa $combinedText))) {
            $findings.Add((New-SpecFinding -Severity 'ERROR' -Code 'SPEC_UNSTRUCTURED_NA' -ReqId $req.id -Message 'Unstructured N/A found; use explicit justification N/A (reason/причина: ...)'))
        }

        if ($isP0 -and -not ($combinedText -match $earsRegex)) {
            $sev = if ($RiskProfile -ceq 'Full' -or $Strict) { 'ERROR' } else { 'WARN' }
            $findings.Add((New-SpecFinding -Severity $sev -Code 'SPEC_EARS_PATTERN_MISSING' -ReqId $req.id -Message 'P0/Must requirement lacks EARS trigger/obligation structure (When/If/Когда/Если + SHALL/ДОЛЖЕН)'))
        }

        if ($combinedText -match $smellRegex -and -not ($combinedText -match $metricRegex)) {
            $sev = if ($Strict) { 'ERROR' } else { 'WARN' }
            $findings.Add((New-SpecFinding -Severity $sev -Code 'SPEC_REQUIREMENT_SMELL' -ReqId $req.id -Message "Vague requirement term '$($Matches[1])' without measurable numeric threshold"))
        }
    }

    # Gherkin acceptance checks
    $accInfo = Parse-SpecAcceptanceDirectory -FullDir $accLoc.FullPath
    if ($accInfo.FeatureFiles -gt 0 -or $RiskProfile -ne 'Lite') {
        foreach ($p0 in $p0Reqs) {
            if (-not $accInfo.Tags.Contains($p0.id)) {
                $findings.Add((New-SpecFinding -Severity 'ERROR' -Code 'SPEC_P0_MISSING_GHERKIN' -ReqId $p0.id -Message "P0/Must requirement has no @$($p0.id) tag in $($accLoc.RelPath)/*.feature"))
            }
        }
        if ($accInfo.ScenarioCount -ge 3) {
            $negRatio = $accInfo.NegativeScenarioCount / [double]$accInfo.ScenarioCount
            if ($negRatio -lt 0.30) {
                $findings.Add((New-SpecFinding -Severity 'WARN' -Code 'SPEC_LOW_NEGATIVE_COVERAGE' -Message "Negative/edge Gherkin scenarios below 30% ($($accInfo.NegativeScenarioCount)/$($accInfo.ScenarioCount))"))
            }
        }
    }

    # Traceability CSV checks
    $traceRows = @()
    if ([IO.File]::Exists($traceLoc.FullPath)) {
        $traceRows = @(Import-Csv -LiteralPath $traceLoc.FullPath)
        $traceSeen = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
        $traceById = @{}
        foreach ($row in $traceRows) {
            $rid = if ($row.PSObject.Properties.Name -contains 'req_id' -and $null -ne $row.req_id) { ([string]$row.req_id).Trim().ToUpperInvariant() } else { '' }
            if ([string]::IsNullOrWhiteSpace($rid) -or -not $reqById.ContainsKey($rid)) {
                $findings.Add((New-SpecFinding -Severity 'ERROR' -Code 'TRACE_UNKNOWN_REQ_ID' -ReqId $rid -Message "Traceability row references unknown req_id '$rid'"))
                continue
            }
            if (-not $traceSeen.Add($rid)) {
                $findings.Add((New-SpecFinding -Severity 'ERROR' -Code 'TRACE_DUPLICATE_REQ_ID' -ReqId $rid -Message "Duplicate req_id '$rid' in $($traceLoc.RelPath)"))
                continue
            }
            $traceById[$rid] = $row
        }

        foreach ($p0 in $p0Reqs) {
            if (-not $traceById.ContainsKey($p0.id)) {
                $findings.Add((New-SpecFinding -Severity 'ERROR' -Code 'TRACE_P0_MISSING' -ReqId $p0.id -Message "P0/Must requirement missing from $($traceLoc.RelPath)"))
            } else {
                $row = $traceById[$p0.id]
                $tid = if ($row.PSObject.Properties.Name -contains 'test_id' -and $null -ne $row.test_id) { ([string]$row.test_id).Trim() } else { '' }
                if ([string]::IsNullOrWhiteSpace($tid)) {
                    $sev = if ($RiskProfile -ceq 'Lite') { 'WARN' } else { 'ERROR' }
                    $findings.Add((New-SpecFinding -Severity $sev -Code 'TRACE_P0_NO_TEST' -ReqId $p0.id -Message "P0/Must requirement has empty test_id in $($traceLoc.RelPath)"))
                }
            }
        }
    } elseif ($RiskProfile -ne 'Lite') {
        $findings.Add((New-SpecFinding -Severity 'ERROR' -Code 'SPEC_TRACEABILITY_MISSING' -Message "Traceability matrix missing for $RiskProfile profile: $($traceLoc.RelPath)"))
    }

    # Assumptions ASM- checks
    $asmSources = [Collections.Generic.List[string]]::new()
    $asmSources.Add($specRaw)
    if ([IO.File]::Exists($asmLoc.FullPath)) {
        $asmSources.Add([IO.File]::ReadAllText($asmLoc.FullPath, $script:SpecUtf8))
    }
    $assumptions = @(Parse-SpecAssumptions -Content ($asmSources -join "`n"))
    foreach ($asm in $assumptions) {
        if (-not $asm.hasVerifyBy) {
            $findings.Add((New-SpecFinding -Severity 'ERROR' -Code 'SPEC_ASM_MISSING_VERIFY_BY' -ReqId $asm.id -Message "Assumption $($asm.id) missing verify_by verification date/gate"))
        }
        if ($asm.unstructuredNa) {
            $findings.Add((New-SpecFinding -Severity 'ERROR' -Code 'SPEC_UNSTRUCTURED_NA' -ReqId $asm.id -Message "Assumption $($asm.id) contains unstructured N/A"))
        }
    }

    $errors = @($findings | Where-Object { $_.severity -ceq 'ERROR' }).Count
    $warnings = @($findings | Where-Object { $_.severity -ceq 'WARN' }).Count
    $status = if ($errors -gt 0) { 'fail' } elseif ($warnings -gt 0) { 'warn' } else { 'pass' }

    return [pscustomobject][ordered]@{
        schemaVersion        = 1
        command              = 'gate -Spec'
        status               = $status
        riskProfile          = $RiskProfile
        strict               = [bool]$Strict
        specPath             = $specLoc.RelPath
        traceabilityPath     = $traceLoc.RelPath
        acceptanceDir        = $accLoc.RelPath
        assumptionsPath      = $asmLoc.RelPath
        requirementCount     = $reqs.Count
        p0Count              = $p0Reqs.Count
        featureFiles         = $accInfo.FeatureFiles
        scenarioCount        = $accInfo.ScenarioCount
        negativeScenarios    = $accInfo.NegativeScenarioCount
        traceabilityRows     = $traceRows.Count
        assumptionCount      = $assumptions.Count
        errorCount           = $errors
        warningCount         = $warnings
        findings             = @($findings)
    }
}

function Invoke-DfSpecConverge {
    <#
    .SYNOPSIS
    Compares SPEC.md requirements against traceability.csv, tests/, acceptance/, and git commits with STALE evidence invalidation.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ProjectRoot,
        [string]$SpecPath = 'spec/spec.md',
        [string]$TraceabilityPath = 'plan/traceability.csv',
        [string]$AcceptanceDir = 'spec/acceptance',
        [string]$BaseRef = '',
        [string]$EvidenceDir = 'evidence',
        [switch]$RequireEvidenceReports,
        [switch]$Strict
    )

    $specLoc = Resolve-SpecScopedPath -ProjectRoot $ProjectRoot -RelativePath $SpecPath
    $traceLoc = Resolve-SpecScopedPath -ProjectRoot $ProjectRoot -RelativePath $TraceabilityPath
    $accLoc = Resolve-SpecScopedPath -ProjectRoot $ProjectRoot -RelativePath $AcceptanceDir
    $evDirLoc = Resolve-SpecScopedPath -ProjectRoot $ProjectRoot -RelativePath $EvidenceDir
    $testsLoc = Resolve-SpecScopedPath -ProjectRoot $ProjectRoot -RelativePath 'tests'
    $rootFull = $specLoc.RootFull
    $explicitEvidenceDir = $PSBoundParameters.ContainsKey('EvidenceDir')

    if (-not [IO.File]::Exists($specLoc.FullPath)) {
        return [pscustomobject][ordered]@{
            schemaVersion   = 1
            command         = 'gate -SpecConverge'
            status          = 'fail'
            error           = 'SPEC_MISSING_FILE'
            specPath        = $specLoc.RelPath
            headSha         = $null
            total           = 0
            implemented     = 0
            partial         = 0
            missing         = 0
            stale           = 0
            items           = @()
        }
    }

    $specRaw = [IO.File]::ReadAllText($specLoc.FullPath, $script:SpecUtf8)
    $parsed = Parse-SpecRequirements -Content $specRaw
    $reqs = @($parsed.Requirements)

    $isGitRepo = $false
    $headSha = $null
    $dirtyNonTraceFiles = [System.Collections.Generic.List[string]]::new()
    $dirtyNonTraceSet = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
    $gitInside = Invoke-SpecCleanGit -WorkingDirectory $rootFull -Arguments @('rev-parse', '--is-inside-work-tree')
    if ($gitInside.ExitCode -eq 0 -and $gitInside.StdOut.Trim() -ceq 'true') {
        $isGitRepo = $true
        $headRes = Invoke-SpecCleanGit -WorkingDirectory $rootFull -Arguments @('rev-parse', 'HEAD')
        if ($headRes.ExitCode -eq 0) {
            $headSha = $headRes.StdOut.Trim()
        }
        if ($headSha) {
            $addDirtyPath = {
                param([string]$RawPath)
                if ([string]::IsNullOrWhiteSpace($RawPath)) { return }
                $relDirty = $RawPath.Trim().Replace('\', '/')
                if ($relDirty.Equals($traceLoc.RelPath, [StringComparison]::OrdinalIgnoreCase) -or
                    $relDirty.StartsWith(($evDirLoc.RelPath.TrimEnd('/') + '/'), [StringComparison]::OrdinalIgnoreCase)) {
                    return
                }
                if ($dirtyNonTraceSet.Add($relDirty)) {
                    $dirtyNonTraceFiles.Add($relDirty)
                }
            }
            $diffDirtyRes = Invoke-SpecCleanGit -WorkingDirectory $rootFull -Arguments @('-c', 'core.quotepath=false', 'diff', '--name-only', 'HEAD', '--')
            if ($diffDirtyRes.ExitCode -eq 0) {
                foreach ($line in @($diffDirtyRes.StdOut -split "`r?`n")) { & $addDirtyPath $line }
            }
            $untrackedRes = Invoke-SpecCleanGit -WorkingDirectory $rootFull -Arguments @('-c', 'core.quotepath=false', 'ls-files', '--others', '--exclude-standard')
            if ($untrackedRes.ExitCode -eq 0) {
                foreach ($line in @($untrackedRes.StdOut -split "`r?`n")) { & $addDirtyPath $line }
            }
        }
    }

    $traceById = @{}
    if ([IO.File]::Exists($traceLoc.FullPath)) {
        foreach ($row in @(Import-Csv -LiteralPath $traceLoc.FullPath)) {
            $rid = if ($row.PSObject.Properties.Name -contains 'req_id' -and $null -ne $row.req_id) { ([string]$row.req_id).Trim().ToUpperInvariant() } else { '' }
            if (-not [string]::IsNullOrWhiteSpace($rid) -and -not $traceById.ContainsKey($rid)) {
                $traceById[$rid] = $row
            }
        }
    }

    $testRefIds = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
    if ([IO.Directory]::Exists($testsLoc.FullPath)) {
        foreach ($tf in @(Get-ChildItem -LiteralPath $testsLoc.FullPath -Recurse -File | Where-Object { $_.Extension -in @('.ps1', '.py', '.ts', '.js', '.cs', '.go', '.rs', '.feature', '.md') -and $_.Length -le 1048576 })) {
            $txt = [IO.File]::ReadAllText($tf.FullName, $script:SpecUtf8)
            foreach ($m in [regex]::Matches($txt, '\b((?:FR|US|NFR|SR|DR|CR|REQ)-\d+)\b', 'IgnoreCase')) {
                $null = $testRefIds.Add($m.Groups[1].Value.ToUpperInvariant())
            }
        }
    }
    $accInfo = Parse-SpecAcceptanceDirectory -FullDir $accLoc.FullPath

    $diffCache = @{}
    $items = [Collections.Generic.List[object]]::new()
    $counts = @{ implemented = 0; partial = 0; missing = 0; stale = 0 }
    $p0Gap = $false
    $verifiedEvidenceReports = 0

    foreach ($req in $reqs) {
        $rid = $req.id
        $isP0 = Test-SpecPriorityIsP0 $req.priority
        $row = if ($traceById.ContainsKey($rid)) { $traceById[$rid] } else { $null }
        $propNames = if ($null -ne $row) { @($row.PSObject.Properties.Name) } else { @() }
        $testId = if ($propNames -contains 'test_id' -and $null -ne $row.test_id) { ([string]$row.test_id).Trim() } else { '' }
        $evId = if ($propNames -contains 'ev_id' -and $null -ne $row.ev_id) { ([string]$row.ev_id).Trim() } else { '' }
        $evSha = if ($propNames -contains 'ev_sha' -and $null -ne $row.ev_sha) { ([string]$row.ev_sha).Trim() } else { '' }
        $evStatus = if ($propNames -contains 'ev_status' -and $null -ne $row.ev_status) { ([string]$row.ev_status).Trim().ToUpperInvariant() } else { '' }
        $evReportCol = if ($propNames -contains 'ev_report' -and $null -ne $row.ev_report) { ([string]$row.ev_report).Trim() } else { '' }
        $evDigestCol = if ($propNames -contains 'ev_digest' -and $null -ne $row.ev_digest) { ([string]$row.ev_digest).Trim() } else { '' }

        $testExists = $false
        if ($testId -match '\.(?:ps1|py|[jt]sx?|cs|go|rs|dart|feature)$') {
            try {
                $testLoc = Resolve-SpecScopedPath -ProjectRoot $rootFull -RelativePath $testId
                $isTestPath = $testLoc.RelPath -match '(?:^|/)(?:tests?|__tests__)/|(?:^|/)test[_-]|[._-]tests?\.|(?:tests?\.cs|test\.dart|\.feature)$'
                $testExists = $isTestPath -and [IO.File]::Exists($testLoc.FullPath) -and
                    -not [string]::IsNullOrWhiteSpace([IO.File]::ReadAllText($testLoc.FullPath, $script:SpecUtf8))
            } catch {
                $testExists = $false
            }
        }

        $evidenceIssue = if ($evId -in @('', 'PENDING', 'NOT_RUN') -or $evSha -in @('', 'PENDING', 'NOT_RUN')) {
            'EVIDENCE_PENDING'
        } elseif ($evId -notmatch '^[A-Za-z0-9][A-Za-z0-9_.-]*$' -or $evSha -notmatch '^[0-9a-f]{40}$') {
            'EVIDENCE_INVALID'
        } elseif (-not $isGitRepo -or -not $headSha) {
            'EVIDENCE_COMMIT_UNVERIFIED'
        } elseif ($evStatus -cne 'PASS') {
            'EVIDENCE_NOT_PASSED'
        } else {
            $null
        }

        $evidenceReportVerified = $false
        if ($null -eq $evidenceIssue) {
            $relRepPath = if (-not [string]::IsNullOrWhiteSpace($evReportCol)) { $evReportCol } else { "$($evDirLoc.RelPath)/$evId.json" }
            $defaultReportExists = $false
            $repLoc = $null
            try {
                $repLoc = Resolve-SpecScopedPath -ProjectRoot $rootFull -RelativePath $relRepPath
                $defaultReportExists = [IO.File]::Exists($repLoc.FullPath)
            } catch {
                $repLoc = $null
            }
            $shouldVerifyReport = [bool]$RequireEvidenceReports -or $explicitEvidenceDir -or
                (-not [string]::IsNullOrWhiteSpace($evReportCol)) -or
                (-not [string]::IsNullOrWhiteSpace($evDigestCol)) -or
                $defaultReportExists
            if ($shouldVerifyReport) {
                if ($null -eq $repLoc -or -not [IO.File]::Exists($repLoc.FullPath)) {
                    $evidenceIssue = 'EVIDENCE_REPORT_MISSING'
                } else {
                    $repBytes = [IO.File]::ReadAllBytes($repLoc.FullPath)
                    $repDigest = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($repBytes)).ToLowerInvariant()
                    if (-not [string]::IsNullOrWhiteSpace($evDigestCol) -and
                        ($evDigestCol -cnotmatch '^[0-9a-fA-F]{64}$' -or $repDigest -cne $evDigestCol.ToLowerInvariant())) {
                        $evidenceIssue = 'EVIDENCE_REPORT_DIGEST_MISMATCH'
                    } else {
                        try {
                            $repJson = [IO.File]::ReadAllText($repLoc.FullPath, $script:SpecUtf8) | ConvertFrom-Json -AsHashtable -NoEnumerate -ErrorAction Stop
                            if ($repJson -isnot [Collections.IDictionary]) {
                                $evidenceIssue = 'EVIDENCE_REPORT_INVALID'
                            } else {
                                $repEvId = if ($repJson.Contains('ev_id')) { [string]$repJson['ev_id'] } elseif ($repJson.Contains('evId')) { [string]$repJson['evId'] } else { '' }
                                $repStatus = if ($repJson.Contains('status')) { ([string]$repJson['status']).Trim().ToUpperInvariant() } elseif ($repJson.Contains('result')) { ([string]$repJson['result']).Trim().ToUpperInvariant() } else { '' }
                                $repSha = if ($repJson.Contains('commit_sha')) { ([string]$repJson['commit_sha']).Trim() } elseif ($repJson.Contains('commitSha')) { ([string]$repJson['commitSha']).Trim() } else { '' }
                                $repTestSha = if ($repJson.Contains('test_sha256')) { ([string]$repJson['test_sha256']).Trim().ToLowerInvariant() } elseif ($repJson.Contains('testSha256')) { ([string]$repJson['testSha256']).Trim().ToLowerInvariant() } else { '' }
                                if ([bool]$RequireEvidenceReports -and [string]::IsNullOrWhiteSpace($repSha)) {
                                    $evidenceIssue = 'EVIDENCE_REPORT_MISSING_COMMIT_SHA'
                                } elseif ($repEvId -cne $evId -or $repStatus -cne 'PASS' -or (-not [string]::IsNullOrWhiteSpace($repSha) -and $repSha -ine $evSha)) {
                                    $evidenceIssue = 'EVIDENCE_REPORT_INVALID'
                                } elseif (-not [string]::IsNullOrWhiteSpace($repTestSha) -and $testExists) {
                                    $actualTestSha = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([IO.File]::ReadAllBytes($testLoc.FullPath))).ToLowerInvariant()
                                    if ($actualTestSha -cne $repTestSha) {
                                        $evidenceIssue = 'EVIDENCE_TEST_HASH_MISMATCH'
                                    } else {
                                        $evidenceReportVerified = $true
                                        $verifiedEvidenceReports++
                                    }
                                } else {
                                    $evidenceReportVerified = $true
                                    $verifiedEvidenceReports++
                                }
                            }
                        } catch {
                            $evidenceIssue = 'EVIDENCE_REPORT_INVALID'
                        }
                    }
                }
            }
        }

        $staleReason = $null
        if ($evStatus -ceq 'STALE') {
            $staleReason = 'EXPLICIT_STALE'
        } elseif ($testExists -and $dirtyNonTraceSet.Contains($testLoc.RelPath)) {
            $staleReason = 'TEST_MODIFIED_UNCOMMITTED'
        } elseif ($evSha -match '^[0-9a-f]{40}$' -and $headSha -and $headSha -ine $evSha) {
            if (-not $diffCache.ContainsKey($evSha)) {
                $dRes = Invoke-SpecCleanGit -WorkingDirectory $rootFull -Arguments @('diff', '--name-only', "${evSha}^{commit}..HEAD", '--')
                $diffCache[$evSha] = $dRes
            }
            $dRes = $diffCache[$evSha]
            if ($dRes.ExitCode -ne 0) {
                $staleReason = 'EV_SHA_UNKNOWN'
            } else {
                $changed = @($dRes.StdOut -split "`r?`n" | ForEach-Object { $_.Trim().Replace('\', '/') } | Where-Object { $_ })
                $nonTraceChanged = @($changed | Where-Object { -not $_.Equals($traceLoc.RelPath, [StringComparison]::OrdinalIgnoreCase) })
                if ($nonTraceChanged -ccontains $specLoc.RelPath -or (@($nonTraceChanged | Where-Object { $_.StartsWith('spec/', [StringComparison]::OrdinalIgnoreCase) }).Count -gt 0)) {
                    $staleReason = 'SPEC_CHANGED_SINCE_EV'
                } elseif ($nonTraceChanged.Count -gt 0) {
                    $staleReason = 'EV_SHA_DRIFT'
                }
            }
        }
        if ($null -eq $staleReason -and $Strict -and $dirtyNonTraceFiles.Count -gt 0) {
            $staleReason = 'WORKING_TREE_DIRTY'
        }

        $hasRef = ($null -ne $row) -or $testRefIds.Contains($rid) -or $accInfo.Tags.Contains($rid)
        $state = if ($null -ne $staleReason) {
            'stale'
        } elseif ($testExists -and $null -eq $evidenceIssue) {
            'implemented'
        } elseif ($hasRef) {
            'partial'
        } else {
            'missing'
        }

        $counts[$state]++
        if (($isP0 -or $Strict) -and $state -cne 'implemented') {
            $p0Gap = $true
        }

        $items.Add([pscustomobject][ordered]@{
            reqId                  = $rid
            priority               = $req.priority
            state                  = $state
            staleReason            = $staleReason
            evidenceIssue          = $evidenceIssue
            evidenceReportVerified = $evidenceReportVerified
            testFileExists         = $testExists
            testId                 = $testId
            evId                   = $evId
            evSha                  = $evSha
            evStatus               = $evStatus
            hasGherkin             = $accInfo.Tags.Contains($rid)
            hasTestRef             = $testRefIds.Contains($rid)
        })
    }

    $status = if ($reqs.Count -eq 0 -or $p0Gap -or $counts.stale -gt 0) {
        'fail'
    } elseif ($counts.partial -gt 0 -or $counts.missing -gt 0) {
        if ($Strict) { 'fail' } else { 'drift' }
    } else {
        'pass'
    }

    return [pscustomobject][ordered]@{
        schemaVersion           = 1
        command                 = 'gate -SpecConverge'
        status                  = $status
        strict                  = [bool]$Strict
        specPath                = $specLoc.RelPath
        traceabilityPath        = $traceLoc.RelPath
        acceptanceDir           = $accLoc.RelPath
        evidenceDir             = $evDirLoc.RelPath
        verifiedEvidenceReports = $verifiedEvidenceReports
        isGitRepo               = $isGitRepo
        headSha                 = $headSha
        workingTreeDirty        = ($dirtyNonTraceFiles.Count -gt 0)
        dirtyFiles              = @($dirtyNonTraceFiles)
        evidenceVerificationMode = 'artifact_attestation_only'
        baseRef                 = $BaseRef
        total                   = $reqs.Count
        implemented             = $counts.implemented
        partial                 = $counts.partial
        missing                 = $counts.missing
        stale                   = $counts.stale
        items                   = @($items)
    }
}

function Test-SpecLifecycleApproval {
    param($Decision, [Collections.IDictionary]$TrustedApprovalKeys, [string]$Gate,
        [string]$CurrentState, [string]$TargetState, [string]$CommitSha)

    if ($Decision -isnot [Collections.IDictionary] -or -not $CommitSha) { return $false }
    $payload = [ordered]@{}
    foreach ($field in @('id', 'gate', 'reason', 'approvedBy', 'role', 'fromState', 'targetState', 'commitSha', 'expiresAt')) {
        $value = $Decision[$field]
        if ($value -isnot [string] -or [string]::IsNullOrWhiteSpace($value)) { return $false }
        $payload[$field] = $value
    }
    $role = $payload.role
    if ($role -cnotin @('owner', 'release-authority') -or $payload.gate -cne $Gate -or
        $payload.fromState -cne $CurrentState -or $payload.targetState -cne $TargetState -or
        $payload.commitSha -cne $CommitSha -or -not $TrustedApprovalKeys.Contains($role)) { return $false }

    $expires = [DateTimeOffset]::MinValue
    if ($payload.expiresAt -cnotmatch '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?(?:Z|[+-]\d{2}:\d{2})$' -or
        -not [DateTimeOffset]::TryParse($payload.expiresAt, [Globalization.CultureInfo]::InvariantCulture,
            [Globalization.DateTimeStyles]::None, [ref]$expires) -or $expires -le [DateTimeOffset]::UtcNow) { return $false }

    $key = [Security.Cryptography.ECDsa]::Create()
    try {
        $key.ImportFromPem([string]$TrustedApprovalKeys[$role])
        $ecParams = $key.ExportParameters($false)
        $oid = if ($null -ne $ecParams.Curve.Oid) { [string]$ecParams.Curve.Oid.Value } else { '' }
        if ($key.KeySize -ne 256 -or $oid -cne '1.2.840.10045.3.1.7') { return $false }
        $signature = [Convert]::FromBase64String([string]$Decision['signatureBase64'])
        $message = [Text.Encoding]::UTF8.GetBytes(($payload | ConvertTo-Json -Compress))
        return $key.VerifyData($message, $signature, [Security.Cryptography.HashAlgorithmName]::SHA256)
    } catch {
        return $false
    } finally {
        $key.Dispose()
    }
}

function Read-SpecTrustedApprovalKeys {
    param([Parameter(Mandatory)][string]$KeysPath)

    $resolved = Assert-SpecLocalPath -Path $KeysPath -MustExist $true
    if (-not [IO.File]::Exists($resolved)) { throw 'LIFECYCLE_TRUSTED_KEYS_INVALID' }
    try {
        $raw = [IO.File]::ReadAllText($resolved, $script:SpecUtf8)
        $obj = $raw | ConvertFrom-Json -AsHashtable -DateKind String -NoEnumerate -ErrorAction Stop
        if ($obj -isnot [Collections.IDictionary]) { throw 'LIFECYCLE_TRUSTED_KEYS_INVALID' }
        $map = if ($obj.Contains('keys') -and ($obj['keys'] -is [Collections.IDictionary])) { $obj['keys'] } else { $obj }
        $result = @{}
        foreach ($kv in $map.GetEnumerator()) {
            if ($kv.Key -isnot [string] -or [string]::IsNullOrWhiteSpace($kv.Key) -or $kv.Value -isnot [string] -or [string]::IsNullOrWhiteSpace($kv.Value)) {
                throw 'LIFECYCLE_TRUSTED_KEYS_INVALID'
            }
            $ec = [Security.Cryptography.ECDsa]::Create()
            try {
                $ec.ImportFromPem([string]$kv.Value)
                $ecParams = $ec.ExportParameters($false)
                $oid = if ($null -ne $ecParams.Curve.Oid) { [string]$ecParams.Curve.Oid.Value } else { '' }
                if ($ec.KeySize -ne 256 -or $oid -cne '1.2.840.10045.3.1.7') {
                    throw 'LIFECYCLE_TRUSTED_KEYS_INVALID'
                }
            } finally {
                $ec.Dispose()
            }
            $result[$kv.Key.Trim()] = [string]$kv.Value
        }
        if ($result.Count -eq 0) { throw 'LIFECYCLE_TRUSTED_KEYS_INVALID' }
        return $result
    } catch {
        throw 'LIFECYCLE_TRUSTED_KEYS_INVALID'
    }
}

function Get-DfLifecycleStatus {
    <#
    .SYNOPSIS
    Validates plan/lifecycle-state.json state machine state, humanOverrides completeness, and optional TargetState transition.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ProjectRoot,
        [string]$StatePath = 'plan/lifecycle-state.json',
        [string]$TargetState = '',
        [Collections.IDictionary]$TrustedApprovalKeys = @{},
        [string]$TrustedApprovalKeysPath = ''
    )

    $effectiveTrustedKeys = @{}
    if (-not [string]::IsNullOrWhiteSpace($TrustedApprovalKeysPath)) {
        $effectiveTrustedKeys = Read-SpecTrustedApprovalKeys -KeysPath $TrustedApprovalKeysPath
    }
    if ($null -ne $TrustedApprovalKeys -and $TrustedApprovalKeys.Count -gt 0) {
        foreach ($kv in $TrustedApprovalKeys.GetEnumerator()) {
            $effectiveTrustedKeys[$kv.Key] = $kv.Value
        }
    }

    $stateLoc = Resolve-SpecScopedPath -ProjectRoot $ProjectRoot -RelativePath $StatePath
    $model = Get-DfLifecycleStates
    $allValidStates = @($model.primaryStates) + @($model.exceptionStates)

    $initialized = $false
    $currentState = 'INTAKE'
    $riskProfile = 'Standard'
    $errors = [Collections.Generic.List[string]]::new()
    $overridesCount = 0
    $overrides = @()

    if ([IO.File]::Exists($stateLoc.FullPath)) {
        $initialized = $true
        try {
            $raw = [IO.File]::ReadAllText($stateLoc.FullPath, $script:SpecUtf8) | ConvertFrom-Json -AsHashtable -DateKind String
        } catch {
            $errors.Add('LIFECYCLE_STATE_INVALID_JSON')
            $raw = $null
        }
        if ($raw -is [Collections.IDictionary]) {
            if ($raw.Contains('currentState') -and -not [string]::IsNullOrWhiteSpace([string]$raw['currentState'])) {
                $currentState = ([string]$raw['currentState']).Trim().ToUpperInvariant()
            } else {
                $errors.Add('LIFECYCLE_INVALID_STATE')
            }
            if ($allValidStates -cnotcontains $currentState) {
                $errors.Add('LIFECYCLE_INVALID_STATE')
            }
            if ($raw.Contains('riskProfile') -and -not [string]::IsNullOrWhiteSpace([string]$raw['riskProfile'])) {
                $riskProfile = ([string]$raw['riskProfile']).Trim()
            }
            if ($riskProfile -cnotin @('Lite', 'Standard', 'Full')) {
                $errors.Add('LIFECYCLE_INVALID_RISK_PROFILE')
            }
            if ($raw.Contains('humanOverrides') -and $null -ne $raw['humanOverrides']) {
                $overrides = @($raw['humanOverrides'])
                foreach ($ov in $overrides) {
                    $overridesCount++
                    if ($ov -isnot [Collections.IDictionary]) {
                        $errors.Add('LIFECYCLE_OVERRIDE_INCOMPLETE')
                        continue
                    }
                    foreach ($reqKey in @('id', 'gate', 'reason', 'approvedBy')) {
                        if (-not $ov.Contains($reqKey) -or [string]::IsNullOrWhiteSpace([string]$ov[$reqKey])) {
                            $errors.Add('LIFECYCLE_OVERRIDE_INCOMPLETE')
                            break
                        }
                    }
                }
            }
        } elseif (-not $errors.Contains('LIFECYCLE_STATE_INVALID_JSON')) {
            $errors.Add('LIFECYCLE_STATE_INVALID_JSON')
        }
    }

    $allowedNext = if ($model.transitions.Contains($currentState)) { @($model.transitions[$currentState]) } else { @() }
    $targetNorm = if ([string]::IsNullOrWhiteSpace($TargetState)) { $null } else { $TargetState.Trim().ToUpperInvariant() }
    $transitionAllowed = $null
    $requiredHumanGate = $null

    if ($null -ne $targetNorm) {
        if ($allValidStates -cnotcontains $targetNorm) {
            $transitionAllowed = $false
            $errors.Add('LIFECYCLE_INVALID_TARGET_STATE')
        } else {
            $transitionAllowed = ($allowedNext -ccontains $targetNorm)
            if (-not $transitionAllowed) {
                $errors.Add('LIFECYCLE_TRANSITION_DENIED')
            }
            if ($model.humanGates.Contains($targetNorm)) {
                $requiredHumanGate = [string]$model.humanGates[$targetNorm]
            }
        }
    }

    $authorized = $null
    if ($null -ne $targetNorm) {
        $authorized = $initialized -and $transitionAllowed -and $errors.Count -eq 0
        if ($authorized -and $requiredHumanGate) {
            $authorized = $false
            if ($effectiveTrustedKeys.Count -gt 0) {
                $head = Invoke-SpecCleanGit -WorkingDirectory $stateLoc.RootFull -Arguments @('rev-parse', '--verify', 'HEAD^{commit}')
                if ($head.ExitCode -eq 0 -and $head.StdOut.Trim() -cmatch '^[0-9a-f]{40}$') {
                    foreach ($ov in $overrides) {
                        if (Test-SpecLifecycleApproval -Decision $ov -TrustedApprovalKeys $effectiveTrustedKeys -Gate $requiredHumanGate -CurrentState $currentState -TargetState $targetNorm -CommitSha $head.StdOut.Trim()) {
                            $authorized = $true
                            break
                        }
                    }
                }
            }
            if (-not $authorized) { $errors.Add('LIFECYCLE_HUMAN_APPROVAL_REQUIRED') }
        }
    }

    $status = if ($errors.Count -gt 0) {
        'fail'
    } elseif (-not $initialized) {
        'uninitialized'
    } else {
        'pass'
    }

    return [pscustomobject][ordered]@{
        schemaVersion      = 1
        command            = 'gate -Lifecycle'
        status             = $status
        initialized        = $initialized
        statePath          = $stateLoc.RelPath
        currentState       = $currentState
        riskProfile        = $riskProfile
        allowedTransitions = $allowedNext
        targetState        = $targetNorm
        transitionEligible = $transitionAllowed
        authorized        = $authorized
        transitionAllowed  = $authorized
        requiredHumanGate  = $requiredHumanGate
        humanGates         = $model.humanGates
        humanOverridesCount = $overridesCount
        errors             = @($errors | Select-Object -Unique)
    }
}

function Invoke-DfIntakeAudit {
    <#
    .SYNOPSIS
    Audits Discovery and Intake completeness: Fact/Interpretation/Assumption separation, trap gallery (B01-B12), blocker questions, ASM- verify_by, and domain glossary.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ProjectRoot,
        [string]$ProtocolPath = 'intake/protocol.md',
        [string]$QuestionsPath = 'intake/questions.md',
        [string]$AssumptionsPath = 'intake/assumptions.md',
        [string]$GlossaryPath = 'spec/glossary.md',
        [ValidateSet('Lite', 'Standard', 'Full')][string]$RiskProfile = 'Standard',
        [switch]$Strict
    )

    $protoLoc = Resolve-SpecScopedPath -ProjectRoot $ProjectRoot -RelativePath $ProtocolPath
    $questLoc = Resolve-SpecScopedPath -ProjectRoot $ProjectRoot -RelativePath $QuestionsPath
    $asmLoc = Resolve-SpecScopedPath -ProjectRoot $ProjectRoot -RelativePath $AssumptionsPath
    $glossLoc = Resolve-SpecScopedPath -ProjectRoot $ProjectRoot -RelativePath $GlossaryPath

    $findings = [Collections.Generic.List[object]]::new()
    $requireIntake = ($RiskProfile -in @('Standard', 'Full'))
    $protocolFactsCount = 0
    $trapChecked = 0
    $trapTotal = 0
    $openBlockers = 0
    $openQuestions = 0
    $assumptionsCount = 0
    $glossaryTermsCount = 0

    if (-not [IO.File]::Exists($protoLoc.FullPath)) {
        if ($requireIntake) {
            $findings.Add((New-SpecFinding -Severity 'ERROR' -Code 'INTAKE_PROTOCOL_MISSING' -Message "Intake protocol not found: $($protoLoc.RelPath)"))
        }
    } else {
        $protoRaw = [IO.File]::ReadAllText($protoLoc.FullPath, $script:SpecUtf8)
        $protoLines = @(Strip-MarkdownCodeFences -Content $protoRaw)
        $hasFactCols = ($protoRaw -match '(?i)(?:Факт|Fact)') -and ($protoRaw -match '(?i)(?:Интерпретац|Interpretation)') -and ($protoRaw -match '(?i)(?:Догадк|Assumption|ASM-)')
        if (-not $hasFactCols) {
            $findings.Add((New-SpecFinding -Severity 'ERROR' -Code 'INTAKE_PROTOCOL_FORMAT_INVALID' -Message "Protocol $($protoLoc.RelPath) must separate Fact, Interpretation, and Assumption columns."))
        }
        $inTable = $false
        $headerSeen = $false
        foreach ($ln in $protoLines) {
            $tr = $ln.Trim()
            if ($tr -match '^\|.*\|$') {
                $cells = @($tr.Trim('|').Split('|') | ForEach-Object { $_.Trim() })
                if (-not $inTable) {
                    $inTable = $true
                    $headerSeen = $true
                    continue
                }
                if ($headerSeen -and ($cells -join '') -match '^[:\-\s]+$') {
                    continue
                }
                if ($cells.Count -ge 3) {
                    $factCell = $cells[1]
                    $interpCell = $cells[2]
                    $isPlaceholder = ($factCell -in @('', '...', '-', 'TBD') -or $interpCell -in @('', '...', '-', 'TBD'))
                    if (-not $isPlaceholder) {
                        $protocolFactsCount++
                    }
                }
            } else {
                $inTable = $false
                $headerSeen = $false
            }
            if ($tr -match '^[-*]\s+\[([ xX])\]\s+B\d{2}\b') {
                $trapTotal++
                if ($Matches[1] -cne ' ') { $trapChecked++ }
            }
        }
        if ($requireIntake -and $protocolFactsCount -eq 0) {
            $findings.Add((New-SpecFinding -Severity 'ERROR' -Code 'INTAKE_PROTOCOL_EMPTY' -Message "Protocol $($protoLoc.RelPath) contains no populated Fact/Interpretation rows (only placeholders)."))
        }
        if ($trapTotal -gt 0 -and $trapChecked -lt $trapTotal) {
            $sev = if ($Strict) { 'ERROR' } else { 'WARN' }
            $findings.Add((New-SpecFinding -Severity $sev -Code 'INTAKE_TRAP_GALLERY_INCOMPLETE' -Message "Trap gallery checklist in $($protoLoc.RelPath) has $trapChecked/$trapTotal items checked."))
        }
    }

    if (-not [IO.File]::Exists($questLoc.FullPath)) {
        if ($requireIntake) {
            $findings.Add((New-SpecFinding -Severity 'ERROR' -Code 'INTAKE_QUESTIONS_MISSING' -Message "Trap gallery questions file not found: $($questLoc.RelPath)"))
        }
    } else {
        $qRaw = [IO.File]::ReadAllText($questLoc.FullPath, $script:SpecUtf8)
        $qLines = @(Strip-MarkdownCodeFences -Content $qRaw)
        foreach ($ln in $qLines) {
            $tr = $ln.Trim()
            if ($tr -match '^\|.*\|$') {
                $cells = @($tr.Trim('|').Split('|') | ForEach-Object { $_.Trim() })
                if ($cells.Count -ge 6 -and $cells[0] -match '^Q-\d+$') {
                    $qid = $cells[0].ToUpperInvariant()
                    $severityCol = $cells[3].ToUpperInvariant()
                    $statusCol = $cells[5].ToUpperInvariant()
                    $isResolved = ($statusCol -match '^(?:RESOLVED|CLOSED|DONE|VERIFIED|N/A(?:\b|\s*\())')
                    if (-not $isResolved) {
                        if ($severityCol -match 'BLOCKER|CRITICAL|P0') {
                            $openBlockers++
                            $findings.Add((New-SpecFinding -Severity 'ERROR' -Code 'INTAKE_OPEN_BLOCKER' -ReqId $qid -Message "Blocker discovery question $qid remains unresolved (status='$($cells[5])')."))
                        } else {
                            $openQuestions++
                            $sev = if ($Strict) { 'ERROR' } else { 'WARN' }
                            $findings.Add((New-SpecFinding -Severity $sev -Code 'INTAKE_OPEN_QUESTION' -ReqId $qid -Message "Discovery question $qid is open (status='$($cells[5])')."))
                        }
                    }
                }
            }
        }
    }

    if (-not [IO.File]::Exists($asmLoc.FullPath)) {
        if ($requireIntake) {
            $findings.Add((New-SpecFinding -Severity 'ERROR' -Code 'INTAKE_ASSUMPTIONS_MISSING' -Message "Assumptions register not found: $($asmLoc.RelPath)"))
        }
    } else {
        $asmRaw = [IO.File]::ReadAllText($asmLoc.FullPath, $script:SpecUtf8)
        $asms = @(Parse-SpecAssumptions -Content $asmRaw)
        $assumptionsCount = $asms.Count
        if ($requireIntake -and $assumptionsCount -eq 0) {
            $findings.Add((New-SpecFinding -Severity 'ERROR' -Code 'INTAKE_ASSUMPTIONS_EMPTY' -Message "Assumptions register $($asmLoc.RelPath) contains no ASM-NNN entries."))
        }
        foreach ($asm in $asms) {
            if (-not $asm.hasVerifyBy -or -not $asm.hasOwner) {
                $findings.Add((New-SpecFinding -Severity 'ERROR' -Code 'INTAKE_ASM_INCOMPLETE' -ReqId $asm.id -Message "Assumption $($asm.id) requires both 'owner' and 'verify_by' date/gate."))
            }
        }
    }

    if (-not [IO.File]::Exists($glossLoc.FullPath)) {
        if ($RiskProfile -ceq 'Full') {
            $findings.Add((New-SpecFinding -Severity 'ERROR' -Code 'INTAKE_GLOSSARY_MISSING' -Message "Domain glossary missing for Full risk profile: $($glossLoc.RelPath)"))
        }
    } else {
        $glRaw = [IO.File]::ReadAllText($glossLoc.FullPath, $script:SpecUtf8)
        $glLines = @(Strip-MarkdownCodeFences -Content $glRaw)
        $inGlTable = $false
        $glHdrSeen = $false
        foreach ($ln in $glLines) {
            $tr = $ln.Trim()
            if ($tr -match '^\|.*\|$') {
                $cells = @($tr.Trim('|').Split('|') | ForEach-Object { $_.Trim() })
                if (-not $inGlTable) {
                    $inGlTable = $true
                    $glHdrSeen = $true
                    continue
                }
                if ($glHdrSeen -and ($cells -join '') -match '^[:\-\s]+$') { continue }
                if ($cells.Count -ge 2 -and -not [string]::IsNullOrWhiteSpace($cells[0]) -and $cells[0] -notin @('...', '-')) {
                    $glossaryTermsCount++
                }
            } else {
                $inGlTable = $false
                $glHdrSeen = $false
                if ($tr -match '^[-*]\s+\*\*[^*]+\*\*') {
                    $glossaryTermsCount++
                }
            }
        }
        if ($glossaryTermsCount -eq 0) {
            $sev = if ($Strict) { 'ERROR' } else { 'WARN' }
            $findings.Add((New-SpecFinding -Severity $sev -Code 'INTAKE_GLOSSARY_EMPTY' -Message "Domain glossary $($glossLoc.RelPath) defines zero domain terms."))
        }
    }

    $s2TextParts = [Collections.Generic.List[string]]::new()
    foreach ($candidateLoc in @($protoLoc, $questLoc, $asmLoc, (Resolve-SpecScopedPath -ProjectRoot $ProjectRoot -RelativePath 'spec/spec.md'))) {
        if ([IO.File]::Exists($candidateLoc.FullPath)) {
            $s2TextParts.Add([IO.File]::ReadAllText($candidateLoc.FullPath, $script:SpecUtf8))
        }
    }
    $s2AutoBreaker = Test-DfS2AutoBreaker -RiskProfile $RiskProfile -SpecText ($s2TextParts -join "`n") -OpenBlockers $openBlockers -OpenQuestions $openQuestions

    $errors = @($findings | Where-Object { $_.severity -ceq 'ERROR' }).Count
    $warnings = @($findings | Where-Object { $_.severity -ceq 'WARN' }).Count
    $status = if ($errors -gt 0) { 'fail' } elseif ($warnings -gt 0) { 'warn' } else { 'pass' }

    return [pscustomobject][ordered]@{
        schemaVersion      = 1
        command            = 'gate -Intake'
        status             = $status
        riskProfile        = $RiskProfile
        strict             = [bool]$Strict
        protocolFactsCount = $protocolFactsCount
        trapGalleryChecked = $trapChecked
        trapGalleryTotal   = $trapTotal
        openBlockers       = $openBlockers
        openQuestions      = $openQuestions
        assumptionsCount   = $assumptionsCount
        glossaryTermsCount = $glossaryTermsCount
        s2AutoBreaker      = $s2AutoBreaker
        errorCount         = $errors
        warningCount       = $warnings
        findings           = @($findings)
    }
}

# Parse the block and flow collections used by OpenAPI. Unsupported YAML features fail closed.
function Split-SpecYamlTopLevel {
    param([string]$Text, [char]$Separator, [switch]$First)

    $parts = [Collections.Generic.List[string]]::new()
    $depth = 0
    $start = 0
    $tokens = [regex]::Matches($Text, '"(?:\\.|[^"\\])*"|''(?:''''|[^''])*''|[\[\]{},:]')
    foreach ($token in $tokens) {
        if ($token.Value -in @('[', '{')) { $depth++; continue }
        if ($token.Value -in @(']', '}')) { $depth--; continue }
        if ($depth -eq 0 -and $token.Value -ceq [string]$Separator) {
            if ($Separator -eq ':' -and $token.Index + 1 -lt $Text.Length -and
                $Text[$token.Index + 1] -notmatch '[\s{\["'']') { continue }
            $parts.Add($Text.Substring($start, $token.Index - $start))
            $start = $token.Index + 1
            if ($First) { break }
        }
    }
    $parts.Add($Text.Substring($start))
    return ,$parts.ToArray()
}

function ConvertFrom-SpecYamlValue {
    param([string]$Text, [int]$Depth)

    if ($Depth -gt 80) { throw 'YAML nesting limit exceeded' }
    $value = $Text.Trim()
    if ($value.StartsWith('{') -or $value.StartsWith('[')) {
        $isMap = $value.StartsWith('{')
        $close = if ($isMap) { '}' } else { ']' }
        if (-not $value.EndsWith($close)) { throw 'Unclosed YAML flow collection' }
        $inner = $value.Substring(1, $value.Length - 2).Trim()
        $parts = if ($inner) { Split-SpecYamlTopLevel $inner ',' } else { @() }
        if ($isMap) {
            $map = [Collections.Specialized.OrderedDictionary]::new([StringComparer]::Ordinal)
            foreach ($part in $parts) {
                $pair = Split-SpecYamlTopLevel $part ':' -First
                if ($pair.Count -ne 2) { throw 'Invalid YAML flow mapping' }
                $key = ConvertFrom-SpecYamlValue $pair[0] ($Depth + 1)
                if ($key -isnot [string] -or -not $key -or $map.Contains($key)) { throw 'Invalid or duplicate YAML key' }
                $map.Add($key, (ConvertFrom-SpecYamlValue $pair[1] ($Depth + 1)))
            }
            return ,$map
        }
        $list = [Collections.Generic.List[object]]::new()
        foreach ($part in $parts) { $list.Add((ConvertFrom-SpecYamlValue $part ($Depth + 1))) }
        return ,$list.ToArray()
    }
    if ($value.StartsWith('"')) { return (ConvertFrom-Json -InputObject $value -NoEnumerate) }
    if ($value.StartsWith("'")) {
        if ($value -notmatch "^'(?:''|[^'])*'$") { throw 'Invalid YAML quoted scalar' }
        return $value.Substring(1, $value.Length - 2).Replace("''", "'")
    }
    if ($value -match '^[&*!?%@#\x60]|^(?:<<|\.\.\.)$') { throw 'Unsupported YAML scalar or directive' }
    if ($value -in @('', '~', 'null')) { return $null }
    return $value
}

function Read-SpecYamlBlock {
    param([object[]]$Lines, [ref]$Index, [int]$Depth)

    if ($Depth -gt 80) { throw 'YAML nesting limit exceeded' }
    $indent = $Lines[$Index.Value].Indent
    $sequence = $Lines[$Index.Value].Text -match '^-(?: |$)'
    $map = [Collections.Specialized.OrderedDictionary]::new([StringComparer]::Ordinal)
    $list = [Collections.Generic.List[object]]::new()
    while ($Index.Value -lt $Lines.Count -and $Lines[$Index.Value].Indent -eq $indent) {
        $line = $Lines[$Index.Value].Text
        if ($sequence -ne ($line -match '^-(?: |$)')) { break }
        $Index.Value++
        $key = $null
        if ($sequence) {
            $value = $line.Substring(1).Trim()
        } else {
            $pair = Split-SpecYamlTopLevel $line ':' -First
            if ($pair.Count -ne 2) { throw 'Invalid YAML block mapping' }
            $key = ConvertFrom-SpecYamlValue $pair[0] ($Depth + 1)
            if ($key -isnot [string] -or -not $key -or $map.Contains($key)) { throw 'Invalid or duplicate YAML key' }
            $value = $pair[1].Trim()
        }

        if ($value -match '^[|>][1-9]?[+-]?$') {
            $scalar = [Collections.Generic.List[string]]::new()
            while ($Index.Value -lt $Lines.Count -and $Lines[$Index.Value].Indent -gt $indent) {
                $scalar.Add($Lines[$Index.Value].Text)
                $Index.Value++
            }
            $node = $scalar -join [char]10
        } elseif (-not $value -and $Index.Value -lt $Lines.Count -and
            ($Lines[$Index.Value].Indent -gt $indent -or
             (-not $sequence -and $Lines[$Index.Value].Indent -eq $indent -and $Lines[$Index.Value].Text -match '^-(?: |$)'))) {
            $node = Read-SpecYamlBlock $Lines $Index ($Depth + 1)
        } else {
            $node = ConvertFrom-SpecYamlValue $value ($Depth + 1)
        }
        if ($sequence) { $list.Add($node) } else { $map.Add($key, $node) }
    }
    if ($sequence) { return ,$list.ToArray() }
    return ,$map
}

function ConvertFrom-SpecOpenApiYaml {
    param([string]$Text)

    if ($Text.TrimStart().StartsWith('{')) {
        return (ConvertFrom-SpecYamlValue $Text 0)
    }
    $lines = [Collections.Generic.List[object]]::new()
    foreach ($rawLine in ($Text -split '\r?\n')) {
        $line = [regex]::Replace($rawLine, '"(?:\\.|[^"\\])*"|''(?:''''|[^''])*''|(?<!\S)#.*$', {
            param($match)
            if ($match.Value.StartsWith('#')) { return '' }
            return $match.Value
        }).TrimEnd()
        if (-not $line.Trim() -or ($lines.Count -eq 0 -and $line -ceq '---')) { continue }
        if ($line -match '^ *\t') { throw 'Invalid YAML indentation' }
        $content = $line.TrimStart()
        $indent = $line.Length - $content.Length
        if ($content -match '^-( +)(.+)$') {
            $item = $Matches[2]
            $itemIndent = $indent + 1 + $Matches[1].Length
            if ($item -notmatch '^[{\[]' -and (Split-SpecYamlTopLevel $item ':' -First).Count -eq 2) {
                $lines.Add(@{ Indent = $indent; Text = '-' })
                $indent = $itemIndent
                $content = $item
            }
        }
        $lines.Add(@{ Indent = $indent; Text = $content })
    }
    if ($lines.Count -eq 0 -or $lines[0].Indent -ne 0) { throw 'Missing YAML root mapping' }
    $position = 0
    $document = Read-SpecYamlBlock $lines.ToArray() ([ref]$position) 0
    if ($position -ne $lines.Count -or $document -isnot [Collections.IDictionary]) { throw 'Invalid YAML root mapping' }
    return ,$document
}

function Get-SpecContractReferences {
    param($Node)

    if ($Node -is [Collections.IDictionary]) {
        if ($Node['$ref'] -is [string] -and $Node['$ref'].StartsWith('#/components/', [StringComparison]::Ordinal)) {
            $Node['$ref']
        }
        foreach ($value in $Node.Values) { Get-SpecContractReferences $value }
    } elseif ($Node -is [array]) {
        foreach ($item in $Node) { Get-SpecContractReferences $item }
    }
}

function Test-SpecContractPointer {
    param([Collections.IDictionary]$Document, [string]$Reference)

    $node = $Document
    foreach ($encoded in [Uri]::UnescapeDataString($Reference.Substring(2)).Split('/')) {
        if ($encoded -match '~(?![01])') { return $false }
        $key = $encoded.Replace('~1', '/').Replace('~0', '~')
        if ($node -is [Collections.IDictionary] -and $node.Contains($key)) {
            $node = $node[$key]
        } elseif ($node -is [array] -and $key -cmatch '^(?:0|[1-9]\d{0,8})$' -and [int]$key -lt $node.Count) {
            $node = $node[[int]$key]
        } else {
            return $false
        }
    }
    return $null -ne $node
}

function Invoke-DfContractAudit {
    <#
    .SYNOPSIS
    Deterministically validates OpenAPI 3.x contract structure, info, operations, RFC 9457 ProblemDetails, internal $refs, insecure URLs, and secrets.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ProjectRoot,
        [string]$ContractPath = 'contracts/openapi.yaml',
        [switch]$Strict
    )

    $loc = Resolve-SpecScopedPath -ProjectRoot $ProjectRoot -RelativePath $ContractPath
    $findings = [Collections.Generic.List[object]]::new()

    if (-not [IO.File]::Exists($loc.FullPath)) {
        $findings.Add((New-SpecFinding -Severity 'ERROR' -Code 'CONTRACT_FILE_MISSING' -Message "OpenAPI contract not found: $($loc.RelPath)"))
        return [pscustomobject][ordered]@{
            schemaVersion  = 1
            command        = 'gate -Contract'
            status         = 'fail'
            contractPath   = $loc.RelPath
            strict         = [bool]$Strict
            openApiVersion = ''
            pathCount      = 0
            operationCount = 0
            refCount       = 0
            brokenRefs     = @()
            hasRfc9457     = $false
            errorCount     = 1
            warningCount   = 0
            findings       = @($findings)
        }
    }

    $raw = [IO.File]::ReadAllText($loc.FullPath, $script:SpecUtf8)
    if ($raw -match '(?:sk-[A-Za-z0-9]{20,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|-----BEGIN (?:RSA|EC|OPENSSH|PRIVATE) KEY-----)') {
        $findings.Add((New-SpecFinding -Severity 'ERROR' -Code 'CONTRACT_SECRET_DETECTED' -Message "Secret or private key marker detected in $($loc.RelPath)."))
    }

    try {
        $document = ConvertFrom-SpecOpenApiYaml $raw
    } catch {
        $document = @{}
        $findings.Add((New-SpecFinding -Severity 'ERROR' -Code 'CONTRACT_YAML_INVALID' -Message 'OpenAPI YAML is malformed or uses unsupported syntax.'))
    }
    $oaVersion = [string]$document['openapi']
    $info = $document['info']
    $hasInfoTitle = $info -is [Collections.IDictionary] -and $info['title'] -is [string] -and -not [string]::IsNullOrWhiteSpace($info['title'])
    $hasInfoVersion = $info -is [Collections.IDictionary] -and $info['version'] -is [string] -and -not [string]::IsNullOrWhiteSpace($info['version'])
    $pathCount = 0
    $operationCount = 0
    $responseMaps = [Collections.Generic.List[object]]::new()
    $paths = $document['paths']
    if ($paths -is [Collections.IDictionary]) {
        foreach ($pathKey in $paths.Keys) {
            if (-not $pathKey.StartsWith('/') -or $paths[$pathKey] -isnot [Collections.IDictionary]) { continue }
            $pathCount++
            foreach ($method in @('get', 'post', 'put', 'patch', 'delete', 'head', 'options', 'trace', 'query')) {
                $operation = $paths[$pathKey][$method]
                if ($operation -is [Collections.IDictionary]) {
                    $operationCount++
                    if ($operation['responses'] -is [Collections.IDictionary]) { $responseMaps.Add($operation['responses']) }
                }
            }
        }
    }
    if ($document.Contains('servers') -and $null -ne $document['servers']) {
        if ($document['servers'] -isnot [Collections.IList]) {
            $findings.Add((New-SpecFinding -Severity 'ERROR' -Code 'CONTRACT_SERVERS_NOT_ARRAY' -Message "Contract $($loc.RelPath) servers field must be an array."))
        } else {
            foreach ($server in $document['servers']) {
                if ($server -is [Collections.IDictionary] -and $server['url'] -match '^http://') {
                    $uri = $null
                    if (-not [Uri]::TryCreate($server['url'], [UriKind]::Absolute, [ref]$uri) -or
                        $uri.Host -notin @('localhost', '127.0.0.1')) {
                        $sev = if ($Strict) { 'ERROR' } else { 'WARN' }
                        $findings.Add((New-SpecFinding -Severity $sev -Code 'CONTRACT_INSECURE_SERVER' -Message 'Non-localhost HTTP server URL detected in contract; prefer HTTPS.'))
                    }
                }
            }
        }
    }
    $components = $document['components']
    $problemProps = $null
    if ($components -is [Collections.IDictionary]) {
        if ($components['responses'] -is [Collections.IDictionary]) { $responseMaps.Add($components['responses']) }
        $schemas = $components['schemas']
        if ($schemas -is [Collections.IDictionary] -and $schemas['ProblemDetails'] -is [Collections.IDictionary]) {
            $problemProps = $schemas['ProblemDetails']['properties']
        }
    }
    $internalRefs = @(Get-SpecContractReferences $document)
    $hasProblemMedia = $false
    foreach ($responses in $responseMaps) {
        foreach ($response in $responses.Values) {
            if ($response -is [Collections.IDictionary] -and $response['content'] -is [Collections.IDictionary] -and
                $response['content']['application/problem+json'] -is [Collections.IDictionary]) {
                $hasProblemMedia = $true
            }
        }
    }

    if ($oaVersion -cnotmatch '^3\.(?:0|1|2)\.\d+$') {
        $findings.Add((New-SpecFinding -Severity 'ERROR' -Code 'CONTRACT_OPENAPI_VERSION_INVALID' -Message "Contract $($loc.RelPath) must declare OpenAPI 3.0.x, 3.1.x, or 3.2.x."))
    }
    if (-not $hasInfoTitle -or -not $hasInfoVersion) {
        $findings.Add((New-SpecFinding -Severity 'ERROR' -Code 'CONTRACT_INFO_INCOMPLETE' -Message "Contract $($loc.RelPath) info section must define title and version."))
    }
    if ($pathCount -eq 0) {
        $findings.Add((New-SpecFinding -Severity 'ERROR' -Code 'CONTRACT_NO_PATHS' -Message "Contract $($loc.RelPath) defines zero API paths."))
    }
    if ($operationCount -eq 0) {
        $findings.Add((New-SpecFinding -Severity 'ERROR' -Code 'CONTRACT_NO_OPERATIONS' -Message "Contract $($loc.RelPath) defines zero HTTP operations."))
    }

    if (-not $hasProblemMedia) {
        $sev = if ($Strict) { 'ERROR' } else { 'WARN' }
        $findings.Add((New-SpecFinding -Severity $sev -Code 'CONTRACT_RFC9457_MISSING' -Message 'Contract omits RFC 9457 application/problem+json error response media type.'))
    }
    if ($problemProps -is [Collections.IDictionary]) {
        $missingPd = @('type', 'title', 'status' | Where-Object { -not $problemProps.Contains($_) })
        if ($missingPd.Count -gt 0) {
            $sev = if ($Strict) { 'ERROR' } else { 'WARN' }
            $findings.Add((New-SpecFinding -Severity $sev -Code 'CONTRACT_PROBLEM_DETAILS_INCOMPLETE' -Message ("ProblemDetails schema misses RFC 9457 fields: " + ($missingPd -join ', '))))
        }
    } elseif ($hasProblemMedia) {
        $sev = if ($Strict) { 'ERROR' } else { 'WARN' }
        $findings.Add((New-SpecFinding -Severity $sev -Code 'CONTRACT_PROBLEM_DETAILS_INCOMPLETE' -Message 'Contract references RFC 9457 media type without components.schemas.ProblemDetails.'))
    }

    $brokenRefs = [Collections.Generic.List[string]]::new()
    foreach ($reference in ($internalRefs | Select-Object -Unique)) {
        if (-not (Test-SpecContractPointer -Document $document -Reference $reference)) {
            $brokenRefs.Add($reference)
            $findings.Add((New-SpecFinding -Severity 'ERROR' -Code 'CONTRACT_BROKEN_REF' -Message "Unresolved internal component reference: $reference"))
        }
    }

    $errors = @($findings | Where-Object { $_.severity -ceq 'ERROR' }).Count
    $warnings = @($findings | Where-Object { $_.severity -ceq 'WARN' }).Count
    $status = if ($errors -gt 0) { 'fail' } elseif ($warnings -gt 0) { 'warn' } else { 'pass' }

    return [pscustomobject][ordered]@{
        schemaVersion  = 1
        command        = 'gate -Contract'
        status         = $status
        contractPath   = $loc.RelPath
        strict         = [bool]$Strict
        openApiVersion = $oaVersion
        pathCount      = $pathCount
        operationCount = $operationCount
        refCount       = $internalRefs.Count
        brokenRefs     = @($brokenRefs)
        hasRfc9457     = [bool]$hasProblemMedia
        errorCount     = $errors
        warningCount   = $warnings
        findings       = @($findings)
    }
}

function New-DfGherkinTestScaffold {
    <#
    .SYNOPSIS
    Generates Oracle-safe, executable test skeletons directly from spec/acceptance/*.feature Gherkin scenarios without skips or tautologies.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ProjectRoot,
        [Parameter(Mandatory)][ValidateSet('ts-web', 'go-service', 'py-api')][string]$Stack,
        [string]$AcceptanceDir = 'spec/acceptance',
        [string]$OutDir = '',
        [switch]$DryRun,
        [switch]$Force
    )

    $accLoc = Resolve-SpecScopedPath -ProjectRoot $ProjectRoot -RelativePath $AcceptanceDir
    if (-not [IO.Directory]::Exists($accLoc.FullPath)) {
        throw 'SPEC_ACCEPTANCE_DIR_MISSING'
    }
    $resolvedOutRel = if ([string]::IsNullOrWhiteSpace($OutDir)) { 'tests/acceptance' } else { $OutDir }
    $outLoc = Resolve-SpecScopedPath -ProjectRoot $ProjectRoot -RelativePath $resolvedOutRel

    $featureFiles = @(Get-ChildItem -LiteralPath $accLoc.FullPath -Filter '*.feature' -File | Sort-Object Name)
    if ($featureFiles.Count -eq 0) {
        throw 'SPEC_SCAFFOLD_NO_SCENARIOS'
    }

    $parsedFeatures = [Collections.Generic.List[object]]::new()
    $allReqIds = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
    $totalScenarios = 0

    foreach ($ff in $featureFiles) {
        $raw = ([IO.File]::ReadAllText($ff.FullName, $script:SpecUtf8)) -replace "`r`n", "`n"
        $lines = $raw -split "`n"
        $featureTags = [Collections.Generic.List[string]]::new()
        $pendingTags = [Collections.Generic.List[string]]::new()
        $featureTitle = [IO.Path]::GetFileNameWithoutExtension($ff.Name)
        $scenarios = [Collections.Generic.List[object]]::new()
        $curScenario = $null
        $inFeatureSeen = $false

        foreach ($ln in $lines) {
            $tr = $ln.Trim()
            if ([string]::IsNullOrWhiteSpace($tr) -or $tr.StartsWith('#', [StringComparison]::Ordinal)) { continue }
            if ($tr.StartsWith('@', [StringComparison]::Ordinal)) {
                foreach ($tm in [regex]::Matches($tr, '@([A-Za-z0-9_-]+)')) {
                    $tagVal = $tm.Groups[1].Value
                    if (-not $inFeatureSeen) { $featureTags.Add($tagVal) }
                    else { $pendingTags.Add($tagVal) }
                }
                continue
            }
            if ($tr -match '^(?:Feature|Функция)\s*:\s*(.+)$') {
                $inFeatureSeen = $true
                $featureTitle = $Matches[1].Trim()
                continue
            }
            if ($tr -match '^(?:Scenario Outline|Scenario|Структура сценария|Сценарий)\s*:\s*(.+)$') {
                $scenTitle = $Matches[1].Trim()
                $reqMatches = @($pendingTags + $featureTags | Where-Object { $_ -match '^(?:FR|US|NFR|SR|DR|CR|REQ)-\d+$' } | ForEach-Object { $_.ToUpperInvariant() } | Select-Object -Unique)
                if ($reqMatches.Count -eq 0) { $reqMatches = @('REQ-000') }
                foreach ($rm in $reqMatches) { $null = $allReqIds.Add($rm) }
                $curScenario = [pscustomobject]@{
                    title  = $scenTitle
                    reqIds = @($reqMatches)
                    tags   = @($pendingTags | Select-Object -Unique)
                    steps  = [Collections.Generic.List[string]]::new()
                }
                $scenarios.Add($curScenario)
                $totalScenarios++
                $pendingTags.Clear()
                continue
            }
            if ($null -ne $curScenario -and $tr -match '^(?:Given|When|Then|And|But|Дано|Когда|Тогда|И|Но)\b') {
                $curScenario.steps.Add($tr)
            }
        }

        if ($scenarios.Count -gt 0) {
            $parsedFeatures.Add([pscustomobject]@{
                stem         = [IO.Path]::GetFileNameWithoutExtension($ff.Name)
                featureTitle = $featureTitle
                scenarios    = @($scenarios)
            })
        }
    }

    if ($totalScenarios -eq 0) {
        throw 'SPEC_SCAFFOLD_NO_SCENARIOS'
    }

    $generatedFiles = [Collections.Generic.List[object]]::new()
    $previews = [Collections.Generic.List[object]]::new()

    if (-not $DryRun -and -not [IO.Directory]::Exists($outLoc.FullPath)) {
        [void][IO.Directory]::CreateDirectory($outLoc.FullPath)
    }

    $usedTargets = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
    foreach ($feat in $parsedFeatures) {
        $stemClean = ($feat.stem -replace '[^A-Za-z0-9]+', '_').Trim('_').ToLowerInvariant()
        if ([string]::IsNullOrWhiteSpace($stemClean)) { $stemClean = 'spec' }

        $baseStem = $stemClean
        $stemSuffix = 2
        while ($true) {
            $candidateName = switch ($Stack) {
                'ts-web'     { "$stemClean.acceptance.test.ts" }
                'go-service' { "${stemClean}_acceptance_test.go" }
                'py-api'     { "test_${stemClean}_acceptance.py" }
            }
            if ($usedTargets.Add($candidateName)) {
                $targetName = $candidateName
                break
            }
            $stemClean = "${baseStem}_${stemSuffix}"
            $stemSuffix++
        }
        $targetFull = Join-Path $outLoc.FullPath $targetName
        $targetRel = "$($outLoc.RelPath)/$targetName"
        $codeLines = [Collections.Generic.List[string]]::new()

        switch ($Stack) {
            'ts-web' {
                $codeLines.Add("import test from 'node:test';")
                $codeLines.Add("import assert from 'node:assert/strict';")
                $codeLines.Add('')
                $codeLines.Add("// Feature: $($feat.featureTitle)")
                foreach ($sc in $feat.scenarios) {
                    $reqLabel = ($sc.reqIds -join ',')
                    $safeTitle = (($sc.title -replace '\\', '\\') -replace "['``\r\n]", ' ').Trim()
                    $codeLines.Add("test('[$reqLabel] $safeTitle', () => {")
                    foreach ($st in $sc.steps) {
                        $codeLines.Add("  // $st")
                    }
                    $codeLines.Add("  assert.fail('TODO($reqLabel): implement acceptance scenario');")
                    $codeLines.Add('});')
                    $codeLines.Add('')
                }
            }
            'go-service' {
                $codeLines.Add('package acceptance_test')
                $codeLines.Add('')
                $codeLines.Add('import "testing"')
                $codeLines.Add('')
                $codeLines.Add("// Feature: $($feat.featureTitle)")
                $pascalStem = (($stemClean -split '_') | ForEach-Object { if ($_.Length -gt 0) { $_.Substring(0, 1).ToUpperInvariant() + $_.Substring(1) } }) -join ''
                $idx = 1
                foreach ($sc in $feat.scenarios) {
                    $reqLabel = ($sc.reqIds -join ',')
                    $safeComment = ($sc.title -replace '[\r\n]+', ' ').Trim()
                    $safeGoTitle = (($safeComment -replace '\\', '\\') -replace '"', '\"') -replace '%', '%%'
                    $fnName = "Test${pascalStem}Scenario${idx}"
                    $codeLines.Add("func ${fnName}(t *testing.T) {")
                    $codeLines.Add("`t// [$reqLabel] $safeComment")
                    foreach ($st in $sc.steps) {
                        $codeLines.Add("`t// $st")
                    }
                    $codeLines.Add("`tt.Fatalf(`"TODO($reqLabel): implement acceptance scenario: $safeGoTitle`")")
                    $codeLines.Add('}')
                    $codeLines.Add('')
                    $idx++
                }
            }
            'py-api' {
                $codeLines.Add('import pytest')
                $codeLines.Add('')
                $codeLines.Add("# Feature: $($feat.featureTitle)")
                $idx = 1
                foreach ($sc in $feat.scenarios) {
                    $reqLabel = ($sc.reqIds -join ',')
                    $safeComment = ($sc.title -replace '[\r\n]+', ' ').Trim()
                    $safeTitle = ($safeComment -replace '\\', '\\') -replace '"', '\"'
                    $codeLines.Add("def test_${stemClean}_scenario_${idx}() -> None:")
                    foreach ($st in $sc.steps) {
                        $codeLines.Add("    # $st")
                    }
                    $codeLines.Add("    pytest.fail(`"TODO($reqLabel): implement acceptance scenario: $safeTitle`")")
                    $codeLines.Add('')
                    $idx++
                }
            }
        }

        $content = (($codeLines -join "`n").TrimEnd("`n")) + "`n"
        $exists = [IO.File]::Exists($targetFull)
        $written = $false
        $skippedExisting = $false
        if (-not $DryRun) {
            if ($exists -and -not $Force) {
                $skippedExisting = $true
            } else {
                [IO.File]::WriteAllText($targetFull, $content, $script:SpecUtf8)
                $written = $true
            }
        } else {
            $previews.Add([pscustomobject][ordered]@{
                path    = $targetRel
                content = $content
            })
        }

        $generatedFiles.Add([pscustomobject][ordered]@{
            path            = $targetRel
            scenarios       = $feat.scenarios.Count
            written         = $written
            skippedExisting = $skippedExisting
        })
    }

    return [pscustomobject][ordered]@{
        schemaVersion = 1
        command       = 'spec scaffold-tests'
        status        = if ($DryRun) { 'dry_run' } else { 'created' }
        stack         = $Stack
        acceptanceDir = $accLoc.RelPath
        outDir        = $outLoc.RelPath
        featureCount  = $parsedFeatures.Count
        scenarioCount = $totalScenarios
        reqIds        = @($allReqIds | Sort-Object)
        files         = @($generatedFiles)
        preview       = @($previews)
    }
}

function Test-DfS2AutoBreaker {
    <#
    .SYNOPSIS
    Enforces ADR-02 S2-AUTO breaker: auto-proceed without pause is allowed only for clean Lite/C1 without risk triggers or open blockers.
    #>
    [CmdletBinding()]
    param(
        [ValidateSet('Lite', 'Standard', 'Full')][string]$RiskProfile = 'Standard',
        [ValidateSet('', 'C1', 'C2', 'C3')][string]$Tier = '',
        [string]$SpecText = '',
        [string]$SpecPath = '',
        [int]$OpenBlockers = 0,
        [int]$OpenQuestions = 0
    )

    $effectiveTier = if (-not [string]::IsNullOrWhiteSpace($Tier)) {
        $Tier
    } else {
        switch ($RiskProfile) {
            'Lite' { 'C1' }
            'Standard' { 'C2' }
            default { 'C3' }
        }
    }

    $combinedText = $SpecText
    if (-not [string]::IsNullOrWhiteSpace($SpecPath)) {
        $resolvedSpec = Assert-SpecLocalPath -Path $SpecPath -MustExist $true
        $fileContent = [IO.File]::ReadAllText($resolvedSpec, $script:SpecUtf8)
        $combinedText = if ([string]::IsNullOrWhiteSpace($combinedText)) { $fileContent } else { "$combinedText`n$fileContent" }
    }

    $triggerPatterns = [ordered]@{
        auth                 = '(?i)\b(?:auth|oauth|jwt|rbac|sso|session|login)\b|парол|авторизац'
        payments             = '(?i)\b(?:payment|billing|stripe|invoice|refund|checkout)\b|оплат|плат[её]ж|эквайринг'
        pii                  = '(?i)\b(?:pii|gdpr|hipaa|152-?fz|personal\s+data)\b|152-?фз|персональн'
        migration            = '(?i)\b(?:migration|alter\s+table|drop\s+table|schema\s+change)\b|миграц'
        external_integration = '(?i)\b(?:webhook|third-?party|external\s+api)\b|внешн\S*\s+интеграц'
        secrets              = '(?i)\b(?:secret|credential|api[_ -]?key|private\s+key)\b'
    }

    $triggeredFlags = [Collections.Generic.List[string]]::new()
    if (-not [string]::IsNullOrWhiteSpace($combinedText)) {
        foreach ($flag in $triggerPatterns.Keys) {
            if ($combinedText -match $triggerPatterns[$flag]) {
                $triggeredFlags.Add($flag)
            }
        }
    }

    $reasonCodes = [Collections.Generic.List[string]]::new()
    if ($RiskProfile -in @('Standard', 'Full')) {
        $reasonCodes.Add('PROFILE_REQUIRES_ASSUMPTION_CARD')
    }
    if ($effectiveTier -ne 'C1') {
        $reasonCodes.Add('TIER_ABOVE_C1')
    }
    if ($OpenBlockers -gt 0) {
        $reasonCodes.Add('OPEN_BLOCKERS_PRESENT')
    }
    if ($triggeredFlags.Count -gt 0) {
        $reasonCodes.Add('RISK_TRIGGER_DETECTED')
    }

    $autoProceed = ($reasonCodes.Count -eq 0)
    $action = if ($autoProceed) { 'AUTO_PROCEED' } else { 'STOP_ASSUMPTION_CARD' }

    return [pscustomobject][ordered]@{
        schemaVersion      = 1
        controlId          = 'ADR-02'
        riskProfile        = $RiskProfile
        tier               = $effectiveTier
        openBlockers       = $OpenBlockers
        openQuestions      = $OpenQuestions
        triggeredRiskFlags = @($triggeredFlags)
        reasonCodes        = @($reasonCodes)
        autoProceed        = $autoProceed
        stopRequired       = (-not $autoProceed)
        action             = $action
    }
}

function Get-SpecItemField {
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

function New-DfContextBudgetManifest {
    <#
    .SYNOPSIS
    Builds an orch.ctxpack.v1 context budget manifest, logging dropped optional items and refusing to drop rules/task (BLOCKED_CONTEXT).
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ProjectRoot,
        [Parameter(Mandatory)][ValidateRange(1, 10000000)][int]$BudgetTokens,
        [Parameter(Mandatory)][AllowEmptyCollection()][object[]]$Items,
        [string]$TaskId = 'T-UNSPECIFIED',
        [string]$OutPath = ''
    )

    $root = Assert-SpecLocalPath -Path $ProjectRoot -MustExist $true
    $catRanks = @{
        rules    = 100
        task     = 100
        contract = 90
        spec     = 80
        test     = 70
        code     = 60
        history  = 40
        other    = 20
    }

    $normalized = [Collections.Generic.List[object]]::new()
    $idx = 0
    foreach ($rawItem in @($Items)) {
        $idx++
        $rawId = [string](Get-SpecItemField -Item $rawItem -Names @('path', 'id', 'name'))
        if ([string]::IsNullOrWhiteSpace($rawId)) { $rawId = "item-$idx" }
        $normId = ($rawId.Trim().Replace('\', '/') -replace '^\./', '')
        if ($normId -match '^[A-Za-z]:/' -or $normId.StartsWith('//') -or $normId.StartsWith('/')) {
            $normId = [IO.Path]::GetFileName($normId)
        }

        $cat = ([string](Get-SpecItemField -Item $rawItem -Names @('category', 'kind', 'type'))).Trim().ToLowerInvariant()
        if ([string]::IsNullOrWhiteSpace($cat)) { $cat = 'other' }
        $rawTok = Get-SpecItemField -Item $rawItem -Names @('tokens', 'tokenCount', 'token_count')
        $tok = if ($null -ne $rawTok) { [Math]::Max(0, [int]$rawTok) } else { 0 }
        $rawPrio = Get-SpecItemField -Item $rawItem -Names @('priority', 'weight')
        $prio = if ($null -ne $rawPrio) { [int]$rawPrio } else { 0 }
        $rawPin = Get-SpecItemField -Item $rawItem -Names @('pinned', 'mandatory')
        $pinned = if ($null -ne $rawPin) { [bool]$rawPin } else { $false }
        $isMandatory = ($cat -in @('rules', 'task')) -or $pinned
        $rankWeight = if ($catRanks.ContainsKey($cat)) { [int]$catRanks[$cat] } else { 20 }

        $normalized.Add([pscustomobject]@{
            id          = $normId
            category    = $cat
            tokens      = $tok
            priority    = $prio
            pinned      = $pinned
            isMandatory = $isMandatory
            rankWeight  = $rankWeight
        })
    }

    $mandatoryItems = @($normalized | Where-Object { $_.isMandatory } | Sort-Object { -$_.rankWeight }, { -$_.priority }, { $_.id })
    $optionalItems = @($normalized | Where-Object { -not $_.isMandatory } | Sort-Object { -$_.rankWeight }, { -$_.priority }, { $_.tokens }, { $_.id })

    $mandatoryTokens = 0
    foreach ($m in $mandatoryItems) { $mandatoryTokens += $m.tokens }

    $included = [Collections.Generic.List[object]]::new()
    $dropped = [Collections.Generic.List[object]]::new()

    foreach ($m in $mandatoryItems) {
        $included.Add([ordered]@{
            id        = $m.id
            category  = $m.category
            tokens    = $m.tokens
            mandatory = $true
            pinned    = $m.pinned
        })
    }

    $usedTokens = $mandatoryTokens
    $blockedCode = $null
    $overflowTokens = 0

    if ($mandatoryTokens -gt $BudgetTokens) {
        $blockedCode = 'BLOCKED_CONTEXT'
        $overflowTokens = $mandatoryTokens - $BudgetTokens
        foreach ($opt in $optionalItems) {
            $dropped.Add([ordered]@{
                id       = $opt.id
                category = $opt.category
                tokens   = $opt.tokens
                reason   = 'BLOCKED_CONTEXT'
            })
        }
    } else {
        foreach ($opt in $optionalItems) {
            if (($usedTokens + $opt.tokens) -le $BudgetTokens) {
                $usedTokens += $opt.tokens
                $included.Add([ordered]@{
                    id        = $opt.id
                    category  = $opt.category
                    tokens    = $opt.tokens
                    mandatory = $false
                    pinned    = $false
                })
            } else {
                $dropped.Add([ordered]@{
                    id       = $opt.id
                    category = $opt.category
                    tokens   = $opt.tokens
                    reason   = 'BUDGET_EXCEEDED'
                })
            }
        }
    }

    $status = if ($null -ne $blockedCode) { 'blocked' } elseif ($dropped.Count -gt 0) { 'trimmed' } else { 'pass' }

    $manifest = [ordered]@{
        schemaVersion   = 'orch.ctxpack.v1'
        status          = $status
        blockedCode     = $blockedCode
        taskId          = $TaskId
        budgetTokens    = $BudgetTokens
        usedTokens      = $usedTokens
        mandatoryTokens = $mandatoryTokens
        overflowTokens  = $overflowTokens
        includedCount   = $included.Count
        droppedCount    = $dropped.Count
        included        = @($included)
        dropped         = @($dropped)
    }

    $jsonText = (($manifest | ConvertTo-Json -Depth 10) -replace "`r`n", "`n").TrimEnd() + "`n"
    $bytes = $script:SpecUtf8.GetBytes($jsonText)
    $manifestSha256 = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($bytes)).ToLowerInvariant()

    $writtenPath = $null
    if (-not [string]::IsNullOrWhiteSpace($OutPath)) {
        $resolvedOut = Assert-SpecLocalPath -Path $OutPath -MustExist $false
        $outDir = Split-Path -Parent $resolvedOut
        if (-not [string]::IsNullOrWhiteSpace($outDir) -and -not [IO.Directory]::Exists($outDir)) {
            [void][IO.Directory]::CreateDirectory($outDir)
        }
        $tmpFile = "$resolvedOut.tmp.$([guid]::NewGuid().ToString('N'))"
        try {
            [IO.File]::WriteAllBytes($tmpFile, $bytes)
            [IO.File]::Move($tmpFile, $resolvedOut, $true)
        } catch {
            if ([IO.File]::Exists($tmpFile)) { [IO.File]::Delete($tmpFile) }
            throw
        }
        $writtenPath = $resolvedOut
    }

    return [pscustomobject][ordered]@{
        schemaVersion   = 'orch.ctxpack.v1'
        status          = $status
        blockedCode     = $blockedCode
        taskId          = $TaskId
        budgetTokens    = $BudgetTokens
        usedTokens      = $usedTokens
        mandatoryTokens = $mandatoryTokens
        overflowTokens  = $overflowTokens
        includedCount   = $included.Count
        droppedCount    = $dropped.Count
        included        = @($included)
        dropped         = @($dropped)
        outPath         = $writtenPath
        manifestSha256  = $manifestSha256
    }
}

Export-ModuleMember -Function @(
    'Get-DfLifecycleStates',
    'Invoke-DfSpecLint',
    'Invoke-DfSpecConverge',
    'Get-DfLifecycleStatus',
    'Invoke-DfIntakeAudit',
    'Invoke-DfContractAudit',
    'New-DfGherkinTestScaffold',
    'Test-DfS2AutoBreaker',
    'New-DfContextBudgetManifest'
)
