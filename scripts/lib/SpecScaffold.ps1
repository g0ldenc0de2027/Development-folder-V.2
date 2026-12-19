#Requires -Version 7.6
# Extracted from SpecEngine.psm1 (Wave 9 / T-434): Gherkin test scaffold, S2 auto-breaker, and context budget manifest.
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
