#Requires -Version 7.6
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Build-KbMentalModel {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ProjectRoot,
        [string]$AsOf,
        [string]$CallerProjectId,
        [string]$CallerRole = 'role:reader',
        [switch]$AllowRestricted,
        [ValidateRange(256,8192)][int]$MaxBytes = 2048,
        [string]$IndexPath
    )

    $ensured = Ensure-FreshKbIndex -ProjectRoot $ProjectRoot -IndexPath $IndexPath
    $params = Get-CallerSqlParams -Corpus $ensured.corpus -CallerProjectId $CallerProjectId -CallerRole $CallerRole -AllowRestricted:([bool]$AllowRestricted) -AsOf $AsOf

    $recSql = @"
SELECT r.id, r.kind, r.title, r.content_sha256, r.recorded_at
FROM records r
WHERE r.kind IN ('mental-model', 'decision', 'lesson', 'observation', 'fact')
  AND r.status IN ('accepted', 'reviewed')
  AND (r.valid_from IS NULL OR r.valid_from <= :as_of)
  AND (r.valid_until IS NULL OR r.valid_until > :as_of)
  AND $($script:Kb2AclRecordSql)
ORDER BY CASE r.kind
    WHEN 'mental-model' THEN 0
    WHEN 'decision' THEN 1
    WHEN 'lesson' THEN 2
    WHEN 'observation' THEN 3
    WHEN 'fact' THEN 4
    ELSE 5
END ASC, r.recorded_at DESC, r.id ASC
LIMIT 30;
"@

    $relSql = @"
SELECT rel.from_entity_id, rel.rel_type, rel.to_entity_id, r.id AS source_record_id
FROM relations rel
JOIN records r ON r.id = rel.source_record_id
JOIN entities e_from ON e_from.entity_id = rel.from_entity_id
JOIN entities e_to ON e_to.entity_id = rel.to_entity_id
WHERE r.status IN ('accepted', 'reviewed')
  AND (rel.valid_from IS NULL OR rel.valid_from <= :as_of)
  AND (rel.valid_until IS NULL OR rel.valid_until > :as_of)
  AND (r.valid_from IS NULL OR r.valid_from <= :as_of)
  AND (r.valid_until IS NULL OR r.valid_until > :as_of)
  AND $($script:Kb2AclRecordSql)
  AND (
      (e_from.classification = 'portfolio-general' AND e_from.scope = 'portfolio')
      OR (
          (e_from.classification != 'restricted' OR :allow_restricted = 1)
          AND (e_from.scope = 'portfolio' OR e_from.origin_project_id = :caller_project_uuid)
      )
  )
  AND (
      (e_to.classification = 'portfolio-general' AND e_to.scope = 'portfolio')
      OR (
          (e_to.classification != 'restricted' OR :allow_restricted = 1)
          AND (e_to.scope = 'portfolio' OR e_to.origin_project_id = :caller_project_uuid)
      )
  )
ORDER BY rel.from_entity_id ASC, rel.rel_type ASC, rel.to_entity_id ASC
LIMIT 30;
"@

    $db = [KbSqliteDb]::Open($ensured.indexPath, $true)
    try {
        $recs = $db.ExecuteQuery($recSql, $params)
        $rels = $db.ExecuteQuery($relSql, $params)
    } finally {
        $db.Dispose()
    }

    $lines = [Collections.Generic.List[string]]::new()
    $lines.Add("# Mental Model ($($params['caller_project_uuid']))")
    $lines.Add("AsOf: $($params['as_of'])")
    $lines.Add('')
    $lines.Add('## Актуальные решения и факты')
    $derivedFrom = [Collections.Generic.List[object]]::new()
    $currentBytes = $script:Kb2Utf8.GetByteCount(($lines -join "`n") + "`n")
    if ($recs.Count -eq 0) {
        $lines.Add('- Нет допущенных активных записей.')
        $currentBytes = $script:Kb2Utf8.GetByteCount(($lines -join "`n") + "`n")
    } else {
        foreach ($r in $recs) {
            $entry = "- [$($r['kind'])] $($r['id']): $($r['title'])"
            $entryBytes = $script:Kb2Utf8.GetByteCount($entry + "`n")
            if (($currentBytes + $entryBytes) -gt ($MaxBytes - 120)) { break }
            $lines.Add($entry)
            $currentBytes += $entryBytes
            $derivedFrom.Add([pscustomobject][ordered]@{
                recordId      = [string]$r['id']
                contentSha256 = [string]$r['content_sha256']
            })
        }
    }
    if ($rels.Count -gt 0) {
        $headerBytes = $script:Kb2Utf8.GetByteCount("`n## Активные связи`n")
        if (($currentBytes + $headerBytes) -le $MaxBytes) {
            $lines.Add('')
            $lines.Add('## Активные связи')
            $currentBytes += $headerBytes
            foreach ($rl in $rels) {
                $edgeLine = "- $($rl['from_entity_id']) --[$($rl['rel_type'])]--> $($rl['to_entity_id']) ($($rl['source_record_id']))"
                $edgeBytes = $script:Kb2Utf8.GetByteCount($edgeLine + "`n")
                if (($currentBytes + $edgeBytes) -gt $MaxBytes) { break }
                $lines.Add($edgeLine)
                $currentBytes += $edgeBytes
            }
        }
    }

    $markdown = ($lines -join "`n") + "`n"
    $byteLen = $script:Kb2Utf8.GetByteCount($markdown)
    return [pscustomobject][ordered]@{
        projectId       = $params['caller_project_uuid']
        asOf            = $params['as_of']
        indexState      = $ensured.indexState
        byteSize        = $byteLen
        maxBytes        = $MaxBytes
        derivedFrom     = @($derivedFrom)
        summaryMarkdown = $markdown
    }
}

function Invoke-KbAcceptDraft {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ProjectRoot,
        [Parameter(Mandatory)][string]$DraftId,
        [Parameter(Mandatory)][string]$RecordId,
        [ValidateSet('decision','lesson','reference','research','fact','experience','observation','mental-model','recipe')][string]$Kind = 'observation',
        [string]$Supersedes,
        [ValidateSet('portfolio-general','internal','project-confidential','restricted')][string]$Classification = 'internal',
        [ValidateSet('project','portfolio')][string]$Scope = 'project',
        [string[]]$Audience,
        [string]$ValidFrom,
        [string]$IndexPath,
        [Alias('retain_cron')][switch]$RetainCron,
        [string]$CallerRole = ''
    )

    if (Test-KbCronContext -RetainCron:([bool]$RetainCron) -CallerRole $CallerRole) { throw 'KB_RETAIN_CRON_FORBIDDEN' }

    if ($DraftId -cnotmatch '\A[a-zA-Z0-9-]{3,64}\z') { throw 'KB2_INVALID_DRAFT_ID' }
    if ($RecordId -cnotmatch '\A[a-z][a-z0-9-]{2,63}\z') { throw 'KB2_RECORD_ID' }

    $fullRoot = Assert-KbLocalPath -Path $ProjectRoot -MustExist:$true
    $dataKbDir = Assert-KbLocalPath -Path (Join-Path $fullRoot 'data/knowledge') -MustExist:$false
    if (-not [IO.Directory]::Exists($dataKbDir)) { [void][IO.Directory]::CreateDirectory($dataKbDir) }
    $lockPath = Join-Path $dataKbDir '.kb-write.lock'
    $lockStream = $null
    $lockDeadline = [DateTime]::UtcNow.AddSeconds(3)
    while ($null -eq $lockStream) {
        try {
            $lockStream = [IO.File]::Open($lockPath, [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
        } catch {
            if ([DateTime]::UtcNow -ge $lockDeadline) { throw 'KB2_WRITE_LOCK_TIMEOUT' }
            Start-Sleep -Milliseconds 40
        }
    }

    try {
        $draftPath = Resolve-KbRelFile -Root $fullRoot -RelativePath "data/knowledge/inbox/$DraftId.json"
        $draft = $script:Kb2Utf8.GetString([IO.File]::ReadAllBytes($draftPath)).TrimStart([char]0xFEFF) | ConvertFrom-Json -AsHashtable -DateKind String
        if ($draft -isnot [Collections.IDictionary]) { throw 'KB2_INVALID_DRAFT' }
        if (($draft.Contains('retain_cron') -and ($draft['retain_cron'] -isnot [bool] -or $draft['retain_cron'])) -or
            (Test-KbCronContext -CallerRole ([string]$draft['callerRole']) -Runtime ([string]$draft['runtime']))) {
            throw 'KB_RETAIN_CRON_FORBIDDEN'
        }

        $corpus = Read-KbCatalogNormalized -Root $fullRoot
        $draftStatus = if ($draft.Contains('status')) { [string]$draft['status'] } else { '' }
        if ($draftStatus -ceq 'accepted') {
            if ($draft.Contains('acceptedRecordId') -and [string]$draft['acceptedRecordId'] -ceq $RecordId) {
                $existingRec = $corpus.records | Where-Object { $_.id -ceq $RecordId } | Select-Object -First 1
                $acceptedSha = if ($draft.Contains('acceptedContentSha256')) { [string]$draft['acceptedContentSha256'] } else { '' }
                if ($null -ne $existingRec -and ([string]::IsNullOrWhiteSpace($acceptedSha) -or $existingRec.contentSha256 -ceq $acceptedSha)) {
                    $indexPathResolved = if (-not [string]::IsNullOrWhiteSpace($IndexPath)) { $IndexPath } else { Join-Path $fullRoot 'data/knowledge/index.sqlite' }
                    $idxResult = Build-KbIndex -ProjectRoot $fullRoot -IndexPath $indexPathResolved
                    return [pscustomobject][ordered]@{
                        status        = 'accepted'
                        draftId       = $DraftId
                        recordId      = $RecordId
                        kind          = $existingRec.kind
                        path          = $existingRec.relPath
                        contentSha256 = $existingRec.contentSha256
                        supersedes    = $existingRec.supersedes
                        catalogSha256 = $idxResult.catalogSha256
                        indexPath     = $idxResult.indexPath
                        idempotent    = $true
                    }
                }
            }
            throw 'KB2_DRAFT_ALREADY_ACCEPTED'
        }
        if (-not [string]::IsNullOrWhiteSpace($draftStatus) -and $draftStatus -cne 'draft') {
            throw "KB2_DRAFT_INVALID_STATUS:$draftStatus"
        }
        if ($draft.Contains('projectId') -and -not [string]::IsNullOrWhiteSpace([string]$draft['projectId']) -and [string]$draft['projectId'] -cne $corpus.projectId) {
            throw 'KB2_DRAFT_PROJECT_MISMATCH'
        }
        if ($draft.Contains('id') -and [string]$draft['id'] -cne $DraftId) {
            throw 'KB2_DRAFT_ID_MISMATCH'
        }

        $title = ([string]$draft['title']).Trim()
        $text = ([string]$draft['text']).Trim()
        $source = ([string]$draft['source']).Trim()
        if ([string]::IsNullOrWhiteSpace($title) -or [string]::IsNullOrWhiteSpace($text)) {
            throw 'KB2_EMPTY_DRAFT'
        }
        $secretParts = [Collections.Generic.List[string]]::new()
        foreach ($key in $draft.Keys) {
            if ($draft[$key] -is [string]) { $secretParts.Add([string]$draft[$key]) }
        }
        Assert-KbNoSecret ($secretParts -join "`n")

        foreach ($existing in $corpus.records) {
            if ($existing.id -ceq $RecordId) { throw 'KB2_RECORD_ALREADY_EXISTS' }
        }
        if ($corpus.schemaVersion -eq 1 -and ($Kind -cnotin @('lesson', 'decision', 'reference', 'research'))) {
            throw 'KB_SCHEMA1_UNSUPPORTED_KIND'
        }
        if (-not [string]::IsNullOrWhiteSpace($Supersedes)) {
            $supExists = $false
            $alreadySuperseded = $false
            foreach ($old in @($corpus.rawDocument['records'])) {
                if ([string]$old['id'] -ceq $Supersedes) {
                    $supExists = $true
                    if ($old.Contains('supersededBy') -and -not [string]::IsNullOrWhiteSpace([string]$old['supersededBy'])) {
                        $alreadySuperseded = $true
                    }
                    if ([string]$old['status'] -ceq 'superseded') {
                        $alreadySuperseded = $true
                    }
                } elseif ($old.Contains('supersedes') -and [string]$old['supersedes'] -ceq $Supersedes) {
                    $alreadySuperseded = $true
                }
            }
            if (-not $supExists) { throw 'KB2_SUPERSEDES_NOT_FOUND' }
            if ($alreadySuperseded) { throw 'KB2_ALREADY_SUPERSEDED' }
        }

        $nowUtc = [DateTimeOffset]::UtcNow
        $recordedAt = $nowUtc.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'", [Globalization.CultureInfo]::InvariantCulture)
        $effValidFrom = if (-not [string]::IsNullOrWhiteSpace($ValidFrom)) {
            ConvertTo-CanonicalUtc $ValidFrom
        } else {
            $recordedAt
        }

        $relRecordPath = "knowledge/records/$RecordId.md"
        $absRecordPath = Assert-KbLocalPath -Path (Join-Path $fullRoot $relRecordPath) -MustExist:$false
        if ([IO.File]::Exists($absRecordPath)) { throw 'KB2_RECORD_FILE_ALREADY_EXISTS' }
        $recDir = Split-Path -Parent $absRecordPath
        if (-not [IO.Directory]::Exists($recDir)) { [void][IO.Directory]::CreateDirectory($recDir) }

        $mdLines = [Collections.Generic.List[string]]::new()
        $mdLines.Add("# $title")
        $mdLines.Add('')
        $mdLines.Add(($text -replace "`r`n", "`n"))
        if (-not [string]::IsNullOrWhiteSpace($source)) {
            $mdLines.Add('')
            $mdLines.Add('## Источники')
            $mdLines.Add('')
            $mdLines.Add("- $source")
        }
        $mdBody = ($mdLines -join "`n") + "`n"
        $mdBytes = $script:Kb2Utf8.GetBytes($mdBody)
        $newSha = Get-BytesSha256 $mdBytes

        $catalogPath = Resolve-KbRelFile -Root $fullRoot -RelativePath 'knowledge/catalog.json'
        $isSchema1 = ($corpus.schemaVersion -eq 1)
        $doc = if ($isSchema1) {
            [ordered]@{
                schemaVersion = 1
                projectId     = $corpus.projectId
                records       = [Collections.Generic.List[object]]::new()
            }
        } else {
            [ordered]@{
                schemaVersion = 2
                collectionId  = $corpus.collectionId
                projectId     = $corpus.projectId
                records       = [Collections.Generic.List[object]]::new()
            }
        }

        $derivedFrom = @()
        foreach ($old in @($corpus.rawDocument['records'])) {
            $copy = [ordered]@{}
            foreach ($k in $old.Keys) { $copy[$k] = $old[$k] }
            if (-not [string]::IsNullOrWhiteSpace($Supersedes) -and [string]$copy['id'] -ceq $Supersedes) {
                $copy['status'] = 'superseded'
                if ($isSchema1) {
                    $copy['review'] = $null
                } else {
                    $copy['validUntil'] = $effValidFrom
                    $copy['supersededBy'] = $RecordId
                    $derivedFrom = @([ordered]@{ recordId = $Supersedes; contentSha256 = [string]$copy['contentSha256'] })
                }
            }
            $doc.records.Add($copy)
        }

        $sourcesList = [string[]]@(if (-not [string]::IsNullOrWhiteSpace($source)) { $source } else { "inbox:$DraftId" })
        $reviewObj = [ordered]@{
            by            = 'owner'
            at            = $recordedAt
            contentSha256 = $newSha
            evidence      = [string[]]@("inbox:$DraftId")
        }

        $newEntry = if ($isSchema1) {
            [ordered]@{
                id            = $RecordId
                kind          = $Kind
                title         = $title
                status        = 'accepted'
                path          = $relRecordPath
                contentSha256 = $newSha
                sources       = $sourcesList
                review        = $reviewObj
            }
        } else {
            $effAudience = [string[]]@(if ($Audience -and $Audience.Count -gt 0) {
                $Audience
            } else {
                @("project:$($corpus.projectId)", 'role:owner', 'role:lead-ai')
            })
            [ordered]@{
                id              = $RecordId
                kind            = $Kind
                title           = $title
                status          = 'accepted'
                path            = $relRecordPath
                contentSha256   = $newSha
                originProjectId = $corpus.projectId
                scope           = $Scope
                classification  = $Classification
                audience        = $effAudience
                recordedAt      = $recordedAt
                validFrom       = $effValidFrom
                validUntil      = $null
                supersedes      = $(if ([string]::IsNullOrWhiteSpace($Supersedes)) { $null } else { $Supersedes })
                supersededBy    = $null
                sources         = $sourcesList
                review          = $reviewObj
                derivedFrom     = [object[]]@($derivedFrom)
            }
        }
        $doc.records.Add($newEntry)

        $catalogBytesBackup = [IO.File]::ReadAllBytes($catalogPath)
        $catalogJson = (($doc | ConvertTo-Json -Depth 16) -replace "`r`n", "`n").TrimEnd() + "`n"
        $tmpCatalogPath = "$catalogPath.tmp." + [guid]::NewGuid().ToString('N')
        $createdRecordFile = $false
        $catalogReplaced = $false
        try {
            $recStream = [IO.File]::Open($absRecordPath, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
            try {
                $recStream.Write($mdBytes, 0, $mdBytes.Length)
                $createdRecordFile = $true
            } finally {
                $recStream.Dispose()
            }
            [IO.File]::WriteAllBytes($tmpCatalogPath, $script:Kb2Utf8.GetBytes($catalogJson))
            [IO.File]::Move($tmpCatalogPath, $catalogPath, $true)
            $catalogReplaced = $true
        } catch {
            if ($createdRecordFile -and [IO.File]::Exists($absRecordPath)) {
                [IO.File]::Delete($absRecordPath)
            }
            if ([IO.File]::Exists($tmpCatalogPath)) { [IO.File]::Delete($tmpCatalogPath) }
            throw
        }

        $draft['status'] = 'accepted'
        $draft['acceptedAt'] = $recordedAt
        $draft['acceptedRecordId'] = $RecordId
        $draft['acceptedContentSha256'] = $newSha
        $draftJson = (($draft | ConvertTo-Json -Depth 16) -replace "`r`n", "`n").TrimEnd() + "`n"
        $tmpDraftPath = "$draftPath.tmp." + [guid]::NewGuid().ToString('N')
        try {
            [IO.File]::WriteAllBytes($tmpDraftPath, $script:Kb2Utf8.GetBytes($draftJson))
            [IO.File]::Move($tmpDraftPath, $draftPath, $true)
        } catch {
            $primaryErr = $_
            $catalogRestored = (-not $catalogReplaced)
            $rollbackErr = $null
            if ($catalogReplaced) {
                $restoreTmp = "$catalogPath.restore." + [guid]::NewGuid().ToString('N')
                try {
                    [IO.File]::WriteAllBytes($restoreTmp, $catalogBytesBackup)
                    [IO.File]::Move($restoreTmp, $catalogPath, $true)
                    $catalogRestored = $true
                } catch {
                    $rollbackErr = $_
                } finally {
                    if ([IO.File]::Exists($restoreTmp)) { try { [IO.File]::Delete($restoreTmp) } catch {} }
                }
            }
            if ($catalogRestored -and $createdRecordFile -and [IO.File]::Exists($absRecordPath)) {
                try { [IO.File]::Delete($absRecordPath) } catch { if ($null -eq $rollbackErr) { $rollbackErr = $_ } }
            }
            if ($null -ne $rollbackErr) {
                throw [AggregateException]::new('KB2_ACCEPT_ROLLBACK_FAILED', [Exception[]]@($primaryErr.Exception, $rollbackErr.Exception))
            }
            throw
        } finally {
            if ([IO.File]::Exists($tmpDraftPath)) { [IO.File]::Delete($tmpDraftPath) }
        }

        Clear-KbIndexFreshnessCache -ProjectRoot $fullRoot
        $indexResult = Build-KbIndex -ProjectRoot $fullRoot -IndexPath $IndexPath
        return [pscustomobject][ordered]@{
            status        = 'accepted'
            draftId       = $DraftId
            recordId      = $RecordId
            kind          = $Kind
            path          = $relRecordPath
            contentSha256 = $newSha
            supersedes    = $(if ([string]::IsNullOrWhiteSpace($Supersedes)) { $null } else { $Supersedes })
            catalogSha256 = $indexResult.catalogSha256
            indexPath     = $indexResult.indexPath
        }
    } finally {
        if ($null -ne $lockStream) {
            $lockStream.Dispose()
            if ([IO.File]::Exists($lockPath)) { [IO.File]::Delete($lockPath) }
        }
    }
}

function Invoke-KbCaptureDraft {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ProjectRoot,
        [Parameter(Mandatory)][string]$Title,
        [Parameter(Mandatory)][string]$Text,
        [Parameter(Mandatory)][string]$Source,
        [Parameter(Mandatory)][string]$Scope,
        [Parameter(Mandatory)][string]$Author,
        [Parameter(Mandatory)][string]$Runtime,
        [Alias('retain_cron')][switch]$RetainCron,
        [string]$CallerRole = ''
    )

    if (Test-KbCronContext -RetainCron:([bool]$RetainCron) -CallerRole $CallerRole -Runtime $Runtime) {
        throw 'KB_RETAIN_CRON_FORBIDDEN'
    }

    foreach ($pair in @(
        @($Title, 300, $false),
        @($Text, 65536, $true),
        @($Source, 1000, $false),
        @($Scope, 300, $false),
        @($Author, 300, $false),
        @($Runtime, 300, $false)
    )) {
        $val = $pair[0]
        $max = $pair[1]
        $ml = $pair[2]
        $bad = if ($ml) { '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F\u202A-\u202E\u2066-\u2069]' } else { '[\x00-\x1F\x7F\u202A-\u202E\u2066-\u2069]' }
        if ([string]::IsNullOrWhiteSpace($val) -or $val.Length -gt $max -or $val -match $bad) {
            throw 'KB2_STRING_INVALID'
        }
    }
    Assert-KbNoSecret ($Title + "`n" + $Text + "`n" + $Source + "`n" + $Scope + "`n" + $Author + "`n" + $Runtime)

    $corpus = Read-KbCatalogNormalized -Root $ProjectRoot
    $captureId = [guid]::NewGuid().ToString('D')
    $proposal = [ordered]@{
        schemaVersion = 2
        id            = $captureId
        projectId     = $corpus.projectId
        createdAt     = [DateTimeOffset]::UtcNow.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'", [Globalization.CultureInfo]::InvariantCulture)
        status        = 'draft'
        title         = $Title
        text          = ($Text -replace "`r`n", "`n")
        source        = $Source
        scope         = $Scope
        author        = $Author
        runtime       = $Runtime
    }
    $serialized = (($proposal | ConvertTo-Json -Depth 8) -replace "`r`n", "`n").TrimEnd() + "`n"
    $bytes = $script:Kb2Utf8.GetBytes($serialized)
    if ($bytes.Length -gt 131072) { throw 'KB2_CAPTURE_TOO_LARGE' }

    $inboxDir = Assert-KbLocalPath -Path (Join-Path $corpus.projectRoot 'data/knowledge/inbox') -MustExist:$false
    if (-not [IO.Directory]::Exists($inboxDir)) {
        [void][IO.Directory]::CreateDirectory($inboxDir)
    }
    $null = Assert-KbLocalPath -Path $inboxDir -MustExist:$true
    $stage = Join-Path $inboxDir ($captureId + '.part')
    $ready = Join-Path $inboxDir ($captureId + '.json')
    $stream = [IO.File]::Open($stage, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
    $moved = $false
    try {
        $stream.Write($bytes, 0, $bytes.Length)
        $stream.Flush($true)
        $stream.Dispose()
        $stream = $null
        [IO.File]::Move($stage, $ready, $false)
        $moved = $true
    } finally {
        if ($null -ne $stream) { $stream.Dispose() }
        if (-not $moved -and [IO.File]::Exists($stage)) { [IO.File]::Delete($stage) }
    }

    return [pscustomobject][ordered]@{
        schemaVersion = 1
        command       = 'capture'
        result        = [pscustomobject][ordered]@{
            id        = $captureId
            projectId = $corpus.projectId
            status    = 'draft'
            admitted  = $false
            sha256    = (Get-BytesSha256 $bytes)
            file      = "data/knowledge/inbox/$captureId.json"
        }
    }
}

function Resolve-KbSharedRoot {
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$ProjectRoot)

    $validateShared = {
        param([string]$Candidate, [string]$ExpectedProjectId = '')
        try {
            $full = Assert-KbLocalPath -Path $Candidate -MustExist:$true
            if (-not [IO.Directory]::Exists($full)) { throw 'KB_SHARED_UNAVAILABLE' }
            $null = Resolve-KbRelFile -Root $full -RelativePath 'knowledge/catalog.json'
            $vaultPath = Join-Path $full '.kb-vault.json'
            if (Test-Path -LiteralPath $vaultPath -PathType Leaf) {
                $vaultObj = $script:Kb2Utf8.GetString([IO.File]::ReadAllBytes($vaultPath)).TrimStart([char]0xFEFF) | ConvertFrom-Json -AsHashtable -DateKind String
                if ($vaultObj -isnot [Collections.IDictionary] -or [string]$vaultObj['vaultRole'] -cne 'unified-kb-obsidian' -or [string]::IsNullOrWhiteSpace([string]$vaultObj['projectId'])) {
                    throw 'KB_SHARED_UNAVAILABLE'
                }
                if (-not [string]::IsNullOrWhiteSpace($ExpectedProjectId) -and [string]$vaultObj['projectId'] -cne $ExpectedProjectId) {
                    throw 'KB_SHARED_UNAVAILABLE'
                }
            } elseif (-not [string]::IsNullOrWhiteSpace($ExpectedProjectId)) {
                throw 'KB_SHARED_UNAVAILABLE'
            }
            return $full
        } catch {
            throw 'KB_SHARED_UNAVAILABLE'
        }
    }

    $rootsFile = [Environment]::GetEnvironmentVariable('DF_WORKSPACE_ROOTS_PATH')
    if (-not [string]::IsNullOrWhiteSpace($rootsFile)) {
        if (-not (Test-Path -LiteralPath $rootsFile -PathType Leaf)) {
            throw 'KB_SHARED_UNAVAILABLE'
        }
        try {
            $safeRootsFile = Assert-KbLocalPath -Path $rootsFile -MustExist:$true
            if ((Get-Item -LiteralPath $safeRootsFile).Length -gt 2097152) { throw 'KB_SHARED_UNAVAILABLE' }
            $rootsObj = $script:Kb2Utf8.GetString([IO.File]::ReadAllBytes($safeRootsFile)).TrimStart([char]0xFEFF) | ConvertFrom-Json -AsHashtable -DateKind String
            if ($rootsObj -is [Collections.IDictionary] -and $rootsObj.Contains('kbRoot') -and $rootsObj['kbRoot'] -is [string] -and -not [string]::IsNullOrWhiteSpace([string]$rootsObj['kbRoot'])) {
                $expId = ''
                if ($rootsObj.Contains('sharedKbAnchor') -and $rootsObj['sharedKbAnchor'] -is [Collections.IDictionary] -and $rootsObj['sharedKbAnchor']['expectedProjectId'] -is [string]) {
                    $expId = [string]$rootsObj['sharedKbAnchor']['expectedProjectId']
                }
                return (& $validateShared ([string]$rootsObj['kbRoot']) $expId)
            }
        } catch {
            throw 'KB_SHARED_UNAVAILABLE'
        }
    }

    $envPath = [Environment]::GetEnvironmentVariable('ETALON_KNOWLEDGE_BASE')
    if (-not [string]::IsNullOrWhiteSpace($envPath)) {
        return (& $validateShared $envPath '')
    }

    $fullProj = Assert-KbLocalPath -Path $ProjectRoot -MustExist:$true
    $searchDirs = [Collections.Generic.List[string]]::new()
    $searchDirs.Add($fullProj)
    $parent1 = Split-Path -Parent $fullProj
    if ($parent1 -and (Split-Path -Leaf $parent1) -ieq '.worktrees') {
        $adminRoot = Split-Path -Parent $parent1
        if ($adminRoot) { $searchDirs.Add($adminRoot) }
    }

    foreach ($dir in $searchDirs) {
        $markerPath = Join-Path $dir '.etalon.json'
        if (-not (Test-Path -LiteralPath $markerPath)) { continue }
        $safeMarker = Assert-KbLocalPath -Path $markerPath -MustExist:$true
        try {
            $markerObj = $script:Kb2Utf8.GetString([IO.File]::ReadAllBytes($safeMarker)).TrimStart([char]0xFEFF) | ConvertFrom-Json -AsHashtable -DateKind String
        } catch {
            throw 'KB_SHARED_UNAVAILABLE'
        }
        if ($markerObj -isnot [Collections.IDictionary] -or -not $markerObj.Contains('knowledge_base') -or $null -eq $markerObj['knowledge_base']) {
            return $null
        }
        $kbLoc = $markerObj['knowledge_base']
        if ($kbLoc -isnot [string] -or [string]::IsNullOrWhiteSpace($kbLoc)) {
            throw 'KB_SHARED_UNAVAILABLE'
        }
        return (& $validateShared $kbLoc)
    }

    return $null
}

function Assert-KbSharedRequired {
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$ProjectRoot, [string]$SharedRoot = '')
    if (-not [string]::IsNullOrWhiteSpace($SharedRoot)) {
        try {
            $full = Assert-KbLocalPath -Path $SharedRoot -MustExist:$true
            if (-not [IO.Directory]::Exists($full)) { throw 'KB_SHARED_REQUIRED_UNAVAILABLE' }
            $null = Resolve-KbRelFile -Root $full -RelativePath 'knowledge/catalog.json'
            return $full
        } catch {
            throw 'KB_SHARED_REQUIRED_UNAVAILABLE'
        }
    }
    try {
        $resolved = Resolve-KbSharedRoot -ProjectRoot $ProjectRoot
    } catch {
        throw 'KB_SHARED_REQUIRED_UNAVAILABLE'
    }
    if ([string]::IsNullOrWhiteSpace($resolved)) {
        throw 'KB_SHARED_REQUIRED_UNAVAILABLE'
    }
    return $resolved
}

function Search-KbFederated {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ProjectRoot,
        [Parameter(Mandatory)][string]$Query,
        [string]$SharedRoot,
        [switch]$IncludeShared,
        [string]$AsOf,
        [string]$CallerProjectId,
        [string]$CallerRole = 'role:reader',
        [string]$EntityId,
        [switch]$AllowRestricted,
        [switch]$IncludeWithdrawn,
        [switch]$IncludeDrafts,
        [ValidateRange(1,100)][int]$Limit = 20,
        [ValidateRange(512,2097152)][int]$MaxOutputBytes = 131072,
        [ValidateRange(0,32768)][int]$TokenBudget = 0,
        [string]$IndexPath
    )

    $fullLocalRoot = Assert-KbLocalPath -Path $ProjectRoot -MustExist:$true
    $localArgs = @{
        ProjectRoot    = $fullLocalRoot
        Query          = $Query
        CallerRole     = $CallerRole
        Limit          = $Limit
        MaxOutputBytes = $MaxOutputBytes
    }
    if ($TokenBudget -gt 0) { $localArgs['TokenBudget'] = $TokenBudget }
    if ($AsOf) { $localArgs['AsOf'] = $AsOf }
    if ($CallerProjectId) { $localArgs['CallerProjectId'] = $CallerProjectId }
    if ($EntityId) { $localArgs['EntityId'] = $EntityId }
    if ($AllowRestricted) { $localArgs['AllowRestricted'] = $true }
    if ($IncludeWithdrawn) { $localArgs['IncludeWithdrawn'] = $true }
    if ($IncludeDrafts) { $localArgs['IncludeDrafts'] = $true }
    if ($IndexPath) { $localArgs['IndexPath'] = $IndexPath }

    $localRes = Search-KbIndex @localArgs
    $combined = [Collections.Generic.List[object]]::new()
    foreach ($rec in $localRes.records) {
        $combined.Add([pscustomobject][ordered]@{
            origin          = 'local'
            collectionId    = $localRes.collectionId
            id              = $rec.id
            kind            = $rec.kind
            title           = $rec.title
            status          = $rec.status
            classification  = $rec.classification
            scope           = $rec.scope
            originProjectId = $rec.originProjectId
            path            = $rec.path
            contentSha256   = $rec.contentSha256
            recordedAt      = $rec.recordedAt
            validFrom       = $rec.validFrom
            validUntil      = $rec.validUntil
            recheckAfter    = $rec.recheckAfter
            supersedes      = $rec.supersedes
            supersededBy    = $rec.supersededBy
            isStale         = $rec.isStale
            freshnessStatus = $rec.freshnessStatus
            snippet         = $rec.snippet
            flagged         = $rec.flagged
            rrfScore        = $rec.rrfScore
        })
    }

    $wantShared = ($IncludeShared -or -not [string]::IsNullOrWhiteSpace($SharedRoot))
    $resolvedShared = $null
    $sharedProjectId = $null
    $totalMatches = [int]$localRes.totalMatches
    $federated = $false

    if ($wantShared) {
        if (-not [string]::IsNullOrWhiteSpace($SharedRoot)) {
            try {
                $resolvedShared = Assert-KbLocalPath -Path $SharedRoot -MustExist:$true
                if (-not [IO.Directory]::Exists($resolvedShared)) { throw 'KB_SHARED_UNAVAILABLE' }
                $null = Resolve-KbRelFile -Root $resolvedShared -RelativePath 'knowledge/catalog.json'
            } catch {
                throw 'KB_SHARED_UNAVAILABLE'
            }
        } else {
            $resolvedShared = Resolve-KbSharedRoot -ProjectRoot $fullLocalRoot
            if ([string]::IsNullOrWhiteSpace($resolvedShared)) {
                throw 'KB_SHARED_UNAVAILABLE'
            }
        }

        if (-not $resolvedShared.Equals($fullLocalRoot, [StringComparison]::OrdinalIgnoreCase)) {
            $sharedCorpus = Read-KbCatalogNormalized -Root $resolvedShared
            $sharedProjectId = $sharedCorpus.projectId
            $sharedIndexDir = if ($IndexPath) { Split-Path -Parent (Assert-KbLocalPath -Path $IndexPath -MustExist:$false) } else { Join-Path $fullLocalRoot '.index' }
            $sharedIndexPath = Join-Path $sharedIndexDir ("shared-{0}.sqlite" -f $sharedCorpus.projectId)

            $effectiveCallerProject = if ($sharedCorpus.schemaVersion -eq 1 -or -not $sharedCorpus.hasExplicitRecordAcl) {
                # Collection-level shared catalogs (Schema 1 or Schema 2 without per-record ACL metadata) use collection projectId.
                $sharedCorpus.projectId
            } elseif (-not [string]::IsNullOrWhiteSpace($CallerProjectId)) {
                $CallerProjectId
            } else {
                $localRes.collectionId
            }

            $sharedArgs = @{
                ProjectRoot     = $resolvedShared
                Query           = $Query
                CallerProjectId = $effectiveCallerProject
                CallerRole      = $CallerRole
                Limit           = $Limit
                MaxOutputBytes  = $MaxOutputBytes
                IndexPath       = $sharedIndexPath
            }
            if ($TokenBudget -gt 0) { $sharedArgs['TokenBudget'] = $TokenBudget }
            if ($AsOf) { $sharedArgs['AsOf'] = $AsOf }
            if ($EntityId) { $sharedArgs['EntityId'] = $EntityId }
            if ($AllowRestricted -and $CallerRole.Trim() -ceq 'role:owner') { $sharedArgs['AllowRestricted'] = $true }
            if ($IncludeWithdrawn) { $sharedArgs['IncludeWithdrawn'] = $true }
            if ($IncludeDrafts) { $sharedArgs['IncludeDrafts'] = $true }

            $sharedRes = Search-KbIndex @sharedArgs
            $federated = $true
            $totalMatches += [int]$sharedRes.totalMatches
            foreach ($rec in $sharedRes.records) {
                $combined.Add([pscustomobject][ordered]@{
                    origin          = 'shared'
                    collectionId    = $sharedRes.collectionId
                    id              = $rec.id
                    kind            = $rec.kind
                    title           = $rec.title
                    status          = $rec.status
                    classification  = $rec.classification
                    scope           = $rec.scope
                    originProjectId = $rec.originProjectId
                    path            = $rec.path
                    contentSha256   = $rec.contentSha256
                    recordedAt      = $rec.recordedAt
                    validFrom       = $rec.validFrom
                    validUntil      = $rec.validUntil
                    recheckAfter    = $rec.recheckAfter
                    supersedes      = $rec.supersedes
                    supersededBy    = $rec.supersededBy
                    isStale         = $rec.isStale
                    freshnessStatus = $rec.freshnessStatus
                    snippet         = $rec.snippet
                    flagged         = $rec.flagged
                    rrfScore        = $rec.rrfScore
                })
            }
        }
    }

    $orderedHits = @(
        $combined | Sort-Object `
            @{ Expression = { [double]$_.rrfScore }; Descending = $true }, `
            @{ Expression = { if ($_.origin -ceq 'local') { 0 } else { 1 } }; Ascending = $true }, `
            @{ Expression = { [string]$_.id }; Ascending = $true } |
            Select-Object -First $Limit
    )

    $finalHits = [Collections.Generic.List[object]]::new()
    foreach ($hit in $orderedHits) {
        $cand = [pscustomobject][ordered]@{
            status          = 'ok'
            federated       = $federated
            recordTrust     = 'untrusted'
            localProjectId  = $localRes.collectionId
            sharedProjectId = $sharedProjectId
            sharedRoot      = $resolvedShared
            asOf            = $localRes.asOf
            query           = $Query
            totalMatches    = $totalMatches
            returned        = $finalHits.Count + 1
            truncated       = $false
            hits            = @($finalHits) + @($hit)
        }
        $bytes = $script:Kb2Utf8.GetByteCount((ConvertTo-Json -InputObject $cand -Depth 10))
        if ($bytes -gt $MaxOutputBytes) {
            if ($finalHits.Count -eq 0 -and -not [string]::IsNullOrEmpty($hit.snippet)) {
                $hit.snippet = ''
                $hit.flagged = Test-KbRecallInstructionMarker -Title $hit.title
                $cand.hits = @($hit)
                $bytes = $script:Kb2Utf8.GetByteCount((ConvertTo-Json -InputObject $cand -Depth 10))
            }
            if ($bytes -gt $MaxOutputBytes) { break }
        }
        $finalHits.Add($hit)
    }

    $fedResp = [pscustomobject][ordered]@{
        status          = 'ok'
        federated       = $federated
        recordTrust     = 'untrusted'
        localProjectId  = $localRes.collectionId
        sharedProjectId = $sharedProjectId
        sharedRoot      = $resolvedShared
        asOf            = $localRes.asOf
        query           = $Query
        totalMatches    = $totalMatches
        returned        = $finalHits.Count
        truncated       = ($finalHits.Count -lt $totalMatches)
        hits            = @($finalHits)
    }
    if ($TokenBudget -gt 0) {
        $fedResp | Add-Member -NotePropertyName 'tokenBudget' -NotePropertyValue $TokenBudget -Force
        $fedResp | Add-Member -NotePropertyName 'estimatedTokens' -NotePropertyValue 0 -Force
        $tokenTruncated = $false
        $estTokens = Measure-KbEstimatedTokens -Text (ConvertTo-Json -InputObject $fedResp -Depth 10 -Compress)
        if ($estTokens -gt $TokenBudget -and $fedResp.returned -gt 0) {
            $tokenTruncated = $true
            $activeHits = @($fedResp.hits)
            $low = 0
            $high = $activeHits.Count
            while ($low -lt $high) {
                $mid = [int][math]::Floor(($low + $high + 1) / 2)
                $fedResp.hits = if ($mid -gt 0) { @($activeHits[0..($mid - 1)]) } else { @() }
                $fedResp.returned = $mid
                $fedResp.truncated = $true
                if ((Measure-KbEstimatedTokens -Text (ConvertTo-Json -InputObject $fedResp -Depth 10 -Compress)) -le $TokenBudget) {
                    $low = $mid
                } else {
                    $high = $mid - 1
                }
            }
            if ($low -eq 0 -and $activeHits.Count -gt 0 -and -not [string]::IsNullOrEmpty([string]$activeHits[0].snippet)) {
                $firstNoSnip = $activeHits[0]
                $firstNoSnip.snippet = ''
                $firstNoSnip.flagged = Test-KbRecallInstructionMarker -Title $firstNoSnip.title
                $fedResp.hits = @($firstNoSnip)
                $fedResp.returned = 1
                $fedResp.truncated = $true
                if ((Measure-KbEstimatedTokens -Text (ConvertTo-Json -InputObject $fedResp -Depth 10 -Compress)) -gt $TokenBudget) {
                    $fedResp.hits = @()
                    $fedResp.returned = 0
                }
            } else {
                $fedResp.hits = if ($low -gt 0) { @($activeHits[0..($low - 1)]) } else { @() }
                $fedResp.returned = $low
            }
        }
        $fedResp.truncated = ($fedResp.returned -lt $totalMatches) -or $tokenTruncated
        $fedResp.estimatedTokens = Measure-KbEstimatedTokens -Text (ConvertTo-Json -InputObject $fedResp -Depth 10 -Compress)
    } else {
        $fedEst = Measure-KbEstimatedTokens -Text (ConvertTo-Json -InputObject $fedResp -Depth 10 -Compress)
        $fedResp | Add-Member -NotePropertyName 'estimatedTokens' -NotePropertyValue $fedEst -Force
    }
    if ($script:Kb2Utf8.GetByteCount((ConvertTo-Json -InputObject $fedResp -Depth 10)) -gt $MaxOutputBytes) {
        $fedResp.sharedRoot = $null
        if ($fedResp.query.Length -gt 64) { $fedResp.query = $fedResp.query.Substring(0, 64) }
        if ($TokenBudget -gt 0) {
        $fedResp | Add-Member -NotePropertyName 'tokenBudget' -NotePropertyValue $TokenBudget -Force
        $fedResp | Add-Member -NotePropertyName 'estimatedTokens' -NotePropertyValue 0 -Force
        $tokenTruncated = $false
        $estTokens = Measure-KbEstimatedTokens -Text (ConvertTo-Json -InputObject $fedResp -Depth 10 -Compress)
        if ($estTokens -gt $TokenBudget -and $fedResp.returned -gt 0) {
            $tokenTruncated = $true
            $activeHits = @($fedResp.hits)
            $low = 0
            $high = $activeHits.Count
            while ($low -lt $high) {
                $mid = [int][math]::Floor(($low + $high + 1) / 2)
                $fedResp.hits = if ($mid -gt 0) { @($activeHits[0..($mid - 1)]) } else { @() }
                $fedResp.returned = $mid
                $fedResp.truncated = $true
                if ((Measure-KbEstimatedTokens -Text (ConvertTo-Json -InputObject $fedResp -Depth 10 -Compress)) -le $TokenBudget) {
                    $low = $mid
                } else {
                    $high = $mid - 1
                }
            }
            if ($low -eq 0 -and $activeHits.Count -gt 0 -and -not [string]::IsNullOrEmpty([string]$activeHits[0].snippet)) {
                $firstNoSnip = $activeHits[0]
                $firstNoSnip.snippet = ''
                $firstNoSnip.flagged = Test-KbRecallInstructionMarker -Title $firstNoSnip.title
                $fedResp.hits = @($firstNoSnip)
                $fedResp.returned = 1
                $fedResp.truncated = $true
                if ((Measure-KbEstimatedTokens -Text (ConvertTo-Json -InputObject $fedResp -Depth 10 -Compress)) -gt $TokenBudget) {
                    $fedResp.hits = @()
                    $fedResp.returned = 0
                }
            } else {
                $fedResp.hits = if ($low -gt 0) { @($activeHits[0..($low - 1)]) } else { @() }
                $fedResp.returned = $low
            }
        }
        $fedResp.truncated = ($fedResp.returned -lt $totalMatches) -or $tokenTruncated
        $fedResp.estimatedTokens = Measure-KbEstimatedTokens -Text (ConvertTo-Json -InputObject $fedResp -Depth 10 -Compress)
    } else {
        $fedEst = Measure-KbEstimatedTokens -Text (ConvertTo-Json -InputObject $fedResp -Depth 10 -Compress)
        $fedResp | Add-Member -NotePropertyName 'estimatedTokens' -NotePropertyValue $fedEst -Force
    }
    if ($script:Kb2Utf8.GetByteCount((ConvertTo-Json -InputObject $fedResp -Depth 10)) -gt $MaxOutputBytes) {
            $compactFed = [pscustomobject][ordered]@{
                status       = 'ok'
                federated    = $federated
                recordTrust  = 'untrusted'
                totalMatches = $totalMatches
                returned     = 0
                truncated    = $true
                hits         = @()
            }
            if ($script:Kb2Utf8.GetByteCount((ConvertTo-Json -InputObject $compactFed -Depth 10)) -gt $MaxOutputBytes) {
                throw 'KB2_OUTPUT_BUDGET_TOO_SMALL'
            }
            return $compactFed
        }
    }
    return $fedResp
}

function Invoke-KbPromoteProposal {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ProjectRoot,
        [Parameter(Mandatory)][string]$RecordId,
        [string]$SharedRoot,
        [string]$Author = 'operator',
        [string]$Audience = 'portfolio-general',
        [switch]$DryRun,
        [Alias('retain_cron')][switch]$RetainCron,
        [string]$CallerRole = '',
        [string]$CallerProjectId = ''
    )

    if (Test-KbCronContext -RetainCron:([bool]$RetainCron) -CallerRole $CallerRole) { throw 'KB_RETAIN_CRON_FORBIDDEN' }

    $fullLocalRoot = Assert-KbLocalPath -Path $ProjectRoot -MustExist:$true
    $localCorpus = Read-KbCatalogNormalized -Root $fullLocalRoot
    $record = @($localCorpus.records | Where-Object { $_.id -ceq $RecordId }) | Select-Object -First 1
    if ($null -eq $record -or $record.status -cne 'accepted') {
        throw 'KB_PROMOTE_NOT_ACCEPTED'
    }
    if ($record.classification -cin @('restricted', 'project-confidential')) {
        throw 'KB_PROMOTE_CLASSIFICATION_FORBIDDEN'
    }
    if (-not [string]::IsNullOrWhiteSpace($CallerProjectId)) {
        if ($CallerProjectId -cne $localCorpus.projectId -and $CallerRole -cne 'role:owner') {
            throw 'KB_PROMOTE_ACL_DENIED'
        }
        if ($CallerRole -cne 'role:owner' -and -not ($record.classification -ceq 'portfolio-general' -and $record.scope -ceq 'portfolio')) {
            $callerPrincipals = @("project:$CallerProjectId", 'portfolio:all')
            if (-not [string]::IsNullOrWhiteSpace($CallerRole)) { $callerPrincipals += $CallerRole }
            $audMatch = @($record.audience | Where-Object { $_ -cin $callerPrincipals }).Count -gt 0
            if (-not $audMatch) {
                throw 'KB_PROMOTE_ACL_DENIED'
            }
        }
    }
    Assert-KbNoSecret ($record.title + "`n" + $record.bodyMarkdown)

    if (-not (Get-Command -Name 'Test-KbSanitizedRecord' -ErrorAction SilentlyContinue)) {
        $sanitizerPath = Join-Path $PSScriptRoot 'KbSanitizer.psm1'
        if ([IO.File]::Exists($sanitizerPath)) {
            Import-Module $sanitizerPath -Force
        }
    }
    if (-not (Get-Command -Name 'Test-KbSanitizedRecord' -ErrorAction SilentlyContinue)) {
        throw 'KB_SANITIZER_UNAVAILABLE'
    }
    $sanCheck = Test-KbSanitizedRecord -Content ($record.title + "`n" + $record.bodyMarkdown) -OriginCommitSha ''
    $sanBlocking = @($sanCheck.findings | Where-Object { $_ -cne 'MISSING_OR_INVALID_ORIGIN_COMMIT_SHA' })
    if ($sanBlocking.Count -gt 0) {
        throw ('KB_PROMOTE_SANITIZER_BLOCKED:' + ($sanBlocking -join ','))
    }

    $resolvedShared = $null
    if (-not [string]::IsNullOrWhiteSpace($SharedRoot)) {
        try {
            $resolvedShared = Assert-KbLocalPath -Path $SharedRoot -MustExist:$true
            if (-not [IO.Directory]::Exists($resolvedShared)) { throw 'KB_SHARED_UNAVAILABLE' }
            $null = Resolve-KbRelFile -Root $resolvedShared -RelativePath 'knowledge/catalog.json'
        } catch {
            $errMsg = [string]$_.Exception.Message
            if ($errMsg -match '^(?:KB_PATH_|KB_SYMLINK_|KB_REPARSE_|KB2_PATH_|KB_LOCAL_PATH_)') { throw }
            throw 'KB_SHARED_UNAVAILABLE'
        }
    } else {
        $resolvedShared = Resolve-KbSharedRoot -ProjectRoot $fullLocalRoot
        if ([string]::IsNullOrWhiteSpace($resolvedShared)) {
            throw 'KB_SHARED_UNAVAILABLE'
        }
    }

    $inboxDir = Assert-KbLocalPath -Path (Join-Path $resolvedShared 'data/knowledge/inbox') -MustExist:$false
    $stamp = [DateTimeOffset]::UtcNow.ToString('yyyyMMddTHHmmssZ', [Globalization.CultureInfo]::InvariantCulture)
    $nonce = ([guid]::NewGuid().ToString('N')).Substring(0, 8)
    $rawRecSlug = ($record.id -replace '[^a-zA-Z0-9_-]', '-')
    if ([string]::IsNullOrWhiteSpace($rawRecSlug)) { $rawRecSlug = 'rec' }
    $suffix = "-$stamp-$nonce"
    $maxSlugLen = 64 - 'promote-'.Length - $suffix.Length
    if ($rawRecSlug.Length -gt $maxSlugLen) {
        $rawRecSlug = $rawRecSlug.Substring(0, $maxSlugLen).TrimEnd('-', '_')
        if ([string]::IsNullOrWhiteSpace($rawRecSlug)) { $rawRecSlug = 'rec' }
    }
    $proposalId = "promote-$rawRecSlug$suffix"
    $relFile = "data/knowledge/inbox/$proposalId.json"
    $ready = Assert-KbLocalPath -Path (Join-Path $inboxDir "$proposalId.json") -MustExist:$false

    $proposal = [ordered]@{
        schemaVersion       = 2
        id                  = $proposalId
        kind                = 'promotion-proposal'
        status              = 'draft'
        sourceProjectId     = $localCorpus.projectId
        sourceRecordId      = $record.id
        sourceKind          = $record.kind
        sourceContentSha256 = $record.contentSha256
        title               = $record.title
        text                = $record.bodyMarkdown
        audience            = @($Audience)
        author              = $Author
        createdAt           = [DateTimeOffset]::UtcNow.ToString('o', [Globalization.CultureInfo]::InvariantCulture)
        provenance          = [ordered]@{
            originCollectionId = $localCorpus.collectionId
            originRelPath      = $record.relPath
            originSha256       = $record.contentSha256
        }
    }

    if (-not $DryRun) {
        [void][IO.Directory]::CreateDirectory($inboxDir)
        $null = Assert-KbLocalPath -Path $inboxDir -MustExist:$true
        $stage = "$ready.part"
        $json = (($proposal | ConvertTo-Json -Depth 10) -replace "`r`n", "`n") + "`n"
        $bytes = $script:Kb2Utf8.GetBytes($json)
        $stream = $null
        $moved = $false
        try {
            $stream = [IO.File]::Open($stage, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
            $stream.Write($bytes, 0, $bytes.Length)
            $stream.Flush($true)
            $stream.Dispose()
            $stream = $null
            [IO.File]::Move($stage, $ready, $false)
            $moved = $true
        } finally {
            if ($null -ne $stream) { $stream.Dispose() }
            if (-not $moved -and [IO.File]::Exists($stage)) { [IO.File]::Delete($stage) }
        }
    }

    return [pscustomobject][ordered]@{
        status              = $(if ($DryRun) { 'dry_run' } else { 'proposed' })
        sharedRoot          = $resolvedShared
        sourceProjectId     = $localCorpus.projectId
        sourceRecordId      = $record.id
        sourceContentSha256 = $record.contentSha256
        file                = $relFile
        proposal            = $proposal
    }
}

. (Join-Path $PSScriptRoot 'KbIndexInbox.ps1')
