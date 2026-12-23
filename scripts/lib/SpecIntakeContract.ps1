#Requires -Version 7.6
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Test-SpecIntakePlaceholder {
    param([AllowEmptyString()][string]$Value)

    $v = ([string]$Value).Trim()
    while ($true) {
        $prev = $v
        if ($v.Length -ge 2 -and (
            ($v.StartsWith('_') -and $v.EndsWith('_')) -or
            ($v.StartsWith('*') -and $v.EndsWith('*')) -or
            ($v.StartsWith('`') -and $v.EndsWith('`')) -or
            ($v.StartsWith('"') -and $v.EndsWith('"')) -or
            ($v.StartsWith("'") -and $v.EndsWith("'")))) {
            $v = $v.Substring(1, $v.Length - 2).Trim()
        }
        $v = $v.TrimEnd([char[]]'.!?;,:').Trim()
        if ($v -ceq $prev) { break }
    }
    if (-not $v) { return $true }
    if ($v -match '(?i)^(?:pending|tbd|todo|none|unknown|later|wip|placeholder|-|—|\?+|n/?a)$') { return $true }
    if ($v -match '(?i)^n/?a\s*\(\s*[^\p{L}\p{N}]*\s*\)$') { return $true }
    return $false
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
    $requiredTrapIds = if ($requireIntake) {
        @('B01', 'B02', 'B03', 'B04', 'B05', 'B06', 'B07', 'B08', 'B09', 'B10', 'B11', 'B12')
    } else {
        @('B01', 'B02')
    }
    $seenProtocolTraps = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    $coveredQuestionTraps = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    $seenQuestionIds = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    $questionsCount = 0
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
            if ($tr -match '^[-*]\s+\[([ xX])\]\s+(B\d{2})\b') {
                $trapId = $Matches[2].ToUpperInvariant()
                $isChecked = ($Matches[1] -cne ' ')
                $trapTotal++
                if ($isChecked) { $trapChecked++ }
                if (-not $seenProtocolTraps.Add($trapId)) {
                    $findings.Add((New-SpecFinding -Severity 'ERROR' -Code 'INTAKE_DUPLICATE_TRAP_ID' -ReqId $trapId -Message "Duplicate trap gallery ID $trapId in $($protoLoc.RelPath)."))
                }
            }
        }
        $missingProtocolTraps = @($requiredTrapIds | Where-Object { -not $seenProtocolTraps.Contains($_) })
        if ($requireIntake -and $protocolFactsCount -eq 0) {
            $findings.Add((New-SpecFinding -Severity 'ERROR' -Code 'INTAKE_PROTOCOL_EMPTY' -Message "Protocol $($protoLoc.RelPath) contains no populated Fact/Interpretation rows (only placeholders)."))
        }
        if ($requireIntake -and $missingProtocolTraps.Count -gt 0) {
            $findings.Add((New-SpecFinding -Severity 'ERROR' -Code 'INTAKE_TRAP_GALLERY_MISSING_IDS' -Message "Protocol $($protoLoc.RelPath) is missing required trap categories: $($missingProtocolTraps -join ', ')."))
        }
        if ($trapTotal -gt 0 -and $trapChecked -lt $trapTotal) {
            $sev = if ($Strict) { 'ERROR' } else { 'WARN' }
            $findings.Add((New-SpecFinding -Severity $sev -Code 'INTAKE_TRAP_GALLERY_INCOMPLETE' -Message "Trap gallery checklist in $($protoLoc.RelPath) has $trapChecked/$trapTotal items checked."))
        }
    }

    $missingProtocolTraps = @($requiredTrapIds | Where-Object { -not $seenProtocolTraps.Contains($_) })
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
                    $questionsCount++
                    $qid = $cells[0].ToUpperInvariant()
                    if (-not $seenQuestionIds.Add($qid)) {
                        $findings.Add((New-SpecFinding -Severity 'ERROR' -Code 'INTAKE_DUPLICATE_QUESTION_ID' -ReqId $qid -Message "Duplicate discovery question ID $qid in $($questLoc.RelPath)."))
                    }
                    foreach ($bm in [regex]::Matches($cells[1], '\b(B\d{2})\b', 'IgnoreCase')) {
                        [void]$coveredQuestionTraps.Add($bm.Groups[1].Value.ToUpperInvariant())
                    }
                    $severityCol = $cells[3].ToUpperInvariant()
                    $ownerCol = $cells[4].Trim()
                    $statusRaw = $cells[5].Trim()
                    $statusCol = $statusRaw.ToUpperInvariant()
                    $answerCol = if ($cells.Count -ge 7) { $cells[6].Trim() } else { '' }
                    $isResolved = ($statusCol -match '^(?:RESOLVED|CLOSED|DONE|VERIFIED|N/A(?:\b|\s*\())')
                    if (-not $isResolved) {
                        if ($severityCol -match 'BLOCKER|CRITICAL|P0') {
                            $openBlockers++
                            $findings.Add((New-SpecFinding -Severity 'ERROR' -Code 'INTAKE_OPEN_BLOCKER' -ReqId $qid -Message "Blocker discovery question $qid remains unresolved (status='$statusRaw')."))
                        } else {
                            $openQuestions++
                            $sev = if ($Strict) { 'ERROR' } else { 'WARN' }
                            $findings.Add((New-SpecFinding -Severity $sev -Code 'INTAKE_OPEN_QUESTION' -ReqId $qid -Message "Discovery question $qid is open (status='$statusRaw')."))
                        }
                    } else {
                        if ($statusCol -match '^N/A') {
                            $inlineNvaReason = if ($statusRaw -match 'N/A\s*\(([^)]*)\)') { $Matches[1].Trim() } else { '' }
                            $inlineKvReason = if ($statusRaw -match '(?i)(?:reason|rationale|причина|обоснование)\s*:\s*(.+?)\s*$') { $Matches[1].Trim() } else { '' }
                            $hasInlineReason = (($inlineNvaReason.Length -ge 3 -and -not (Test-SpecIntakePlaceholder -Value $inlineNvaReason)) -or
                                ($inlineKvReason.Length -ge 3 -and -not (Test-SpecIntakePlaceholder -Value $inlineKvReason)))
                            $hasAnswerReason = (-not (Test-SpecIntakePlaceholder -Value $answerCol) -and $answerCol.Length -ge 4)
                            if (-not $hasInlineReason -and -not $hasAnswerReason) {
                                $findings.Add((New-SpecFinding -Severity 'ERROR' -Code 'INTAKE_NA_REASON_MISSING' -ReqId $qid -Message "Discovery question $qid marked N/A without explicit rationale."))
                            }
                        } elseif (Test-SpecIntakePlaceholder -Value $answerCol) {
                            $findings.Add((New-SpecFinding -Severity 'ERROR' -Code 'INTAKE_PLACEHOLDER_ANSWER' -ReqId $qid -Message "Resolved discovery question $qid has empty or placeholder answer ('$answerCol')."))
                        }
                        if ($Strict -and ([string]::IsNullOrWhiteSpace($ownerCol) -or $ownerCol -match '^(?:-|—|TBD|\.\.\.)$')) {
                            $findings.Add((New-SpecFinding -Severity 'ERROR' -Code 'INTAKE_QUESTION_OWNER_MISSING' -ReqId $qid -Message "Resolved discovery question $qid is missing an owner."))
                        }
                    }
                }
            }
        }
        if ($requireIntake -and $questionsCount -eq 0) {
            $findings.Add((New-SpecFinding -Severity 'ERROR' -Code 'INTAKE_QUESTIONS_EMPTY' -Message "Discovery questions file $($questLoc.RelPath) contains zero Q-NNN rows for $RiskProfile risk profile."))
        }
        $missingQuestionTraps = @($requiredTrapIds | Where-Object { -not $coveredQuestionTraps.Contains($_) })
        if ($requireIntake -and $missingQuestionTraps.Count -gt 0) {
            $findings.Add((New-SpecFinding -Severity 'ERROR' -Code 'INTAKE_QUESTIONS_MISSING_TRAP_IDS' -Message "Discovery questions $($questLoc.RelPath) are missing required trap categories: $($missingQuestionTraps -join ', ')."))
        }
    }
    $missingQuestionTraps = @($requiredTrapIds | Where-Object { -not $coveredQuestionTraps.Contains($_) })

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
        protocolFactsCount       = $protocolFactsCount
        trapGalleryChecked       = $trapChecked
        trapGalleryTotal         = $trapTotal
        requiredTrapGalleryCount = $requiredTrapIds.Count
        missingProtocolTrapIds   = @($missingProtocolTraps)
        questionsCount           = $questionsCount
        missingQuestionTrapIds   = @($missingQuestionTraps)
        openBlockers             = $openBlockers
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

function Resolve-SpecContractPointerNode {
    param([Collections.IDictionary]$Document, [string]$Reference)

    if ([string]::IsNullOrWhiteSpace($Reference) -or -not $Reference.StartsWith('#/', [StringComparison]::Ordinal)) { return $null }
    $node = $Document
    foreach ($encoded in [Uri]::UnescapeDataString($Reference.Substring(2)).Split('/')) {
        if ($encoded -match '~(?![01])') { return $null }
        $key = $encoded.Replace('~1', '/').Replace('~0', '~')
        if ($node -is [Collections.IDictionary] -and $node.Contains($key)) {
            $node = $node[$key]
        } elseif ($node -is [array] -and $key -cmatch '^(?:0|[1-9]\d{0,8})$' -and [int]$key -lt $node.Count) {
            $node = $node[[int]$key]
        } else {
            return $null
        }
    }
    if ($null -eq $node) { return $null }
    return ,$node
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
    $operationResponseMaps = [Collections.Generic.List[object]]::new()
    $paths = $document['paths']
    if ($paths -is [Collections.IDictionary]) {
        foreach ($pathKey in $paths.Keys) {
            if (-not $pathKey.StartsWith('/') -or $paths[$pathKey] -isnot [Collections.IDictionary]) { continue }
            $pathCount++
            foreach ($method in @('get', 'post', 'put', 'patch', 'delete', 'head', 'options', 'trace', 'query')) {
                $operation = $paths[$pathKey][$method]
                if ($operation -is [Collections.IDictionary]) {
                    $operationCount++
                    if ($operation['responses'] -is [Collections.IDictionary]) { $operationResponseMaps.Add($operation['responses']) }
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
        $schemas = $components['schemas']
        if ($schemas -is [Collections.IDictionary] -and $schemas['ProblemDetails'] -is [Collections.IDictionary]) {
            $problemProps = $schemas['ProblemDetails']['properties']
        }
    }
    $internalRefs = @(Get-SpecContractReferences $document)
    $hasProblemMedia = $false
    foreach ($responses in $operationResponseMaps) {
        foreach ($response in $responses.Values) {
            $resolvedResponse = $response
            $seenResponseRefs = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
            $responseRefDepth = 0
            while ($resolvedResponse -is [Collections.IDictionary] -and
                $resolvedResponse.Contains('$ref') -and $resolvedResponse['$ref'] -is [string] -and
                $resolvedResponse['$ref'].StartsWith('#/components/responses/', [StringComparison]::Ordinal) -and
                $responseRefDepth -lt 8 -and $seenResponseRefs.Add([string]$resolvedResponse['$ref'])) {
                $resolvedResponse = Resolve-SpecContractPointerNode -Document $document -Reference ([string]$resolvedResponse['$ref'])
                $responseRefDepth++
            }
            if ($resolvedResponse -is [Collections.IDictionary] -and $resolvedResponse['content'] -is [Collections.IDictionary] -and
                $resolvedResponse['content']['application/problem+json'] -is [Collections.IDictionary]) {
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

. (Join-Path $PSScriptRoot 'SpecScaffold.ps1')
