#Requires -Version 7.6
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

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

    $reqIdRegex = '((?:FR|US|NFR|SR|DR|CR|REQ|IR|UI)-\d+)'
    if (-not [string]::IsNullOrWhiteSpace($specPath)) {
        $specRaw = [IO.File]::ReadAllText($specPath, $script:HandoverUtf8)
        $parsedSpec = Get-DfSpecRequirements -Content $specRaw
        foreach ($r in @($parsedSpec.Requirements)) {
            $rid = ([string]$r.id).ToUpperInvariant()
            if ($reqSet.Add($rid)) {
                $reqIds.Add($rid)
                $summaryText = if (-not [string]::IsNullOrWhiteSpace([string]$r.title)) {
                    [string]$r.title
                } elseif (-not [string]::IsNullOrWhiteSpace([string]$r.description)) {
                    [string]$r.description
                } else {
                    $rid
                }
                $cleanLn = ($summaryText -replace '\|', ' ' -replace '\s+', ' ').Trim()
                if ($cleanLn.Length -gt 120) { $cleanLn = $cleanLn.Substring(0, 117) + '...' }
                $reqSummaries[$rid] = $cleanLn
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
                        if ($tg -match "^$reqIdRegex$") {
                            $up = $Matches[1].ToUpperInvariant()
                            if ($scenReqRefs -cnotcontains $up) { $scenReqRefs.Add($up) }
                        }
                    }
                    if ($scenReqRefs.Count -eq 0) {
                        foreach ($ft in $featureTags) {
                            if ($ft -match "^$reqIdRegex$") {
                                $up = $Matches[1].ToUpperInvariant()
                                if ($scenReqRefs -cnotcontains $up) { $scenReqRefs.Add($up) }
                            }
                        }
                    }
                    if ($scenReqRefs.Count -eq 0) {
                        foreach ($tm in [regex]::Matches($title, "\b$reqIdRegex\b", 'IgnoreCase')) {
                            $up = $tm.Groups[1].Value.ToUpperInvariant()
                            if ($scenReqRefs -cnotcontains $up) { $scenReqRefs.Add($up) }
                        }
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
                    $reqRef = if ($scenReqRefs.Count -gt 0) { ($scenReqRefs -join ', ') } else { 'GENERAL' }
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

    $linkedReqIdsList = @($reqIds | Where-Object { $linkedReqSet.Contains($_) })
    $emittedReqSet = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    foreach ($sc in $scenarios) {
        foreach ($rr in @($sc.reqIds)) {
            if ($reqSet.Contains([string]$rr)) { [void]$emittedReqSet.Add([string]$rr) }
        }
    }
    $parityVerified = ($emittedReqSet.Count -eq $linkedReqIdsList.Count)
    foreach ($lid in $linkedReqIdsList) {
        if (-not $emittedReqSet.Contains([string]$lid)) { $parityVerified = $false }
    }

    return [pscustomobject][ordered]@{
        status                = 'ok'
        projectName           = $projName
        requirementCount      = $reqIds.Count
        requirementsDefined   = $reqIds.Count
        requirementsLinked    = $linkedKnownCount
        requirementsExecuted  = 0
        requirementsAccepted  = 0
        specRequirementIds    = @($reqIds)
        linkedRequirementIds  = @($linkedReqIdsList)
        unlinkedRequirements  = @($unlinkedRequirements)
        unknownRequirements   = @($unknownReqList)
        parityVerified        = $parityVerified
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
