#Requires -Version 7.6
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Assert-KbLocalPath {
    param(
        [Parameter(Mandatory)][string]$Path,
        [bool]$MustExist = $false
    )
    if ([string]::IsNullOrWhiteSpace($Path) -or $Path -match '^[\\/]{2}' -or $Path -match '^\\\\\?\\') {
        throw 'KB2_INVALID_PATH'
    }
    $fullPath = [IO.Path]::GetFullPath($Path)
    if ($fullPath -notmatch '\A[A-Za-z]:[\\/]' -or -not [IO.Path]::IsPathFullyQualified($fullPath)) {
        throw 'KB2_INVALID_PATH'
    }
    $vol = [IO.Path]::GetPathRoot($fullPath)
    if (-not [IO.Directory]::Exists($vol)) { throw 'KB2_ROOT_UNAVAILABLE' }

    $cursor = $vol
    foreach ($part in $fullPath.Substring($vol.Length).Split([IO.Path]::DirectorySeparatorChar, [StringSplitOptions]::RemoveEmptyEntries)) {
        $cursor = [IO.Path]::Combine($cursor, $part)
        try {
            $attr = [IO.File]::GetAttributes($cursor)
        } catch [IO.FileNotFoundException], [IO.DirectoryNotFoundException] {
            if ($MustExist -and $cursor.Equals($fullPath, [StringComparison]::OrdinalIgnoreCase)) {
                throw 'KB2_PATH_MISSING'
            }
            continue
        }
        if (($attr -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
            throw 'KB2_REPARSE_POINT'
        }
    }
    if ($MustExist -and -not (Test-Path -LiteralPath $fullPath)) {
        throw 'KB2_PATH_MISSING'
    }
    return $fullPath
}

function Resolve-KbRelFile {
    param(
        [Parameter(Mandatory)][string]$Root,
        [Parameter(Mandatory)][string]$RelativePath
    )
    if ($RelativePath -isnot [string] -or $RelativePath -notmatch '\A[a-zA-Z0-9._/-]+\z' -or
        $RelativePath -match '(^|/)\.\.?(/|$)' -or $RelativePath.StartsWith('/') -or
        $RelativePath.EndsWith('/') -or $RelativePath.Contains('//')) {
        throw 'KB2_INVALID_REL_PATH'
    }
    $joined = [IO.Path]::GetFullPath((Join-Path $Root $RelativePath))
    $prefix = [IO.Path]::TrimEndingDirectorySeparator($Root) + [IO.Path]::DirectorySeparatorChar
    if (-not $joined.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) {
        throw 'KB2_PATH_ESCAPE'
    }
    return (Assert-KbLocalPath -Path $joined -MustExist $true)
}

function ConvertTo-CanonicalUtc {
    param([AllowNull()][object]$Value)
    if ($null -eq $Value -or ($Value -is [string] -and [string]::IsNullOrWhiteSpace($Value))) {
        return $null
    }
    if ($Value -isnot [string]) { throw 'KB2_INVALID_TIMESTAMP' }
    $dto = [DateTimeOffset]::MinValue
    if (-not [DateTimeOffset]::TryParse($Value, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::AssumeUniversal, [ref]$dto)) {
        throw 'KB2_INVALID_TIMESTAMP'
    }
    return $dto.ToUniversalTime().ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", [Globalization.CultureInfo]::InvariantCulture)
}

function Get-BytesSha256([byte[]]$Bytes) {
    return [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($Bytes)).ToLowerInvariant()
}

function Assert-KbNoSecret([string]$Text) {
    $pattern = '(?:-----BEGIN [A-Z ]*PRIVATE KEY|(?i:(?:api[_-]?key|password|secret|token)\s*[:=]\s*\S{8,})|(?<![A-Za-z0-9_-])(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}|glpat-[A-Za-z0-9_-]{20,}|npm_[A-Za-z0-9]{20,}|hf_[A-Za-z0-9]{20,}|(?:AKIA|ASIA)[A-Z0-9]{16}|xox[baprs]-[A-Za-z0-9-]{10,}|(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}|AIza[0-9A-Za-z_-]{35}|SG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}))'
    if ($Text -match $pattern) { throw 'KB2_POSSIBLE_SECRET' }
}

function Test-KbCronContext {
    param(
        [bool]$RetainCron = $false,
        [AllowEmptyString()][string]$CallerRole = '',
        [AllowEmptyString()][string]$Runtime = ''
    )

    if ($RetainCron) { return $true }
    if ($CallerRole -match '(?i)(?:^|[:_-])(cron|scheduler)(?:$|[:_-])') { return $true }
    if ($Runtime -match '(?i)(?:^|[:_-])(cron|scheduler)(?:$|[:_-])') { return $true }
    foreach ($envKey in @('DF_CRON_CONTEXT', 'KB_CRON_CONTEXT', 'RETAIN_CRON')) {
        $val = [Environment]::GetEnvironmentVariable($envKey)
        if (-not [string]::IsNullOrWhiteSpace($val) -and $val.Trim() -imatch '^(1|true|yes)$') {
            return $true
        }
    }
    return $false
}

function Read-KbCatalogNormalized {
    param([Parameter(Mandatory)][string]$Root, [byte[]]$CatalogBytes)
    $fullRoot = Assert-KbLocalPath -Path $Root -MustExist $true
    $catalogPath = Resolve-KbRelFile -Root $fullRoot -RelativePath 'knowledge/catalog.json'
    if ($null -eq $CatalogBytes) { $CatalogBytes = [IO.File]::ReadAllBytes($catalogPath) }
    $catalogSha = Get-BytesSha256 $catalogBytes
    $doc = $script:Kb2Utf8.GetString($catalogBytes).TrimStart([char]0xFEFF) | ConvertFrom-Json -AsHashtable -DateKind String
    if ($doc -isnot [Collections.IDictionary]) { throw 'KB2_CATALOG_INVALID' }

    $sv = $doc['schemaVersion']
    if ($sv -isnot [int] -and $sv -isnot [long]) { throw 'KB2_SCHEMA_VERSION' }
    if ($sv -notin 1, 2) { throw 'KB2_SCHEMA_VERSION' }

    $projectId = [string]$doc['projectId']
    $g = [guid]::Empty
    if (-not [guid]::TryParseExact($projectId, 'D', [ref]$g) -or $g -eq [guid]::Empty) {
        throw 'KB2_INVALID_PROJECT_ID'
    }
    $collectionId = if ($doc.Contains('collectionId') -and -not [string]::IsNullOrWhiteSpace([string]$doc['collectionId'])) {
        [string]$doc['collectionId']
    } else { $projectId }

    $rawRecords = @($doc['records'])
    $normalized = [Collections.Generic.List[object]]::new()
    $seenIds = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    $seenSupersedes = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    $hasExplicitRecordAcl = $false

    foreach ($rec in $rawRecords) {
        if ($rec -isnot [Collections.IDictionary]) { throw 'KB2_RECORD_INVALID' }
        $id = [string]$rec['id']
        if ([string]::IsNullOrWhiteSpace($id) -or $id -cnotmatch '\A[a-z][a-z0-9-]{2,63}\z' -or -not $seenIds.Add($id)) {
            throw 'KB2_RECORD_ID'
        }
        $kind = [string]$rec['kind']
        if ($kind -cnotin $script:Kb2ValidKinds) { throw 'KB2_RECORD_KIND' }
        $status = [string]$rec['status']
        if ($status -cnotin $script:Kb2ValidStatuses) { throw 'KB2_RECORD_STATUS' }
        $title = [string]$rec['title']
        if ([string]::IsNullOrWhiteSpace($title)) { throw 'KB2_RECORD_TITLE' }

        $relPath = [string]$rec['path']
        if ($relPath -cnotmatch '\Aknowledge/records/[a-z0-9][a-z0-9-]*\.md\z') { throw 'KB2_RECORD_PATH' }
        $absPath = Resolve-KbRelFile -Root $fullRoot -RelativePath $relPath
        $bodyBytes = [IO.File]::ReadAllBytes($absPath)
        $actualSha = Get-BytesSha256 $bodyBytes
        $expectedSha = [string]$rec['contentSha256']
        if ($actualSha -cne $expectedSha) { throw 'KB2_HASH_MISMATCH' }
        $bodyMd = $script:Kb2Utf8.GetString($bodyBytes).TrimStart([char]0xFEFF)

        if (($rec.Contains('scope') -and $null -ne $rec['scope']) -or
            ($rec.Contains('classification') -and $null -ne $rec['classification']) -or
            ($rec.Contains('originProjectId') -and $null -ne $rec['originProjectId']) -or
            ($rec.Contains('audience') -and $null -ne $rec['audience'])) {
            $hasExplicitRecordAcl = $true
        }

        $classification = if ($rec.Contains('classification') -and $null -ne $rec['classification']) {
            [string]$rec['classification']
        } else { 'internal' }
        if ($classification -cnotin $script:Kb2ValidClassifications) { throw 'KB2_INVALID_CLASSIFICATION' }

        $scope = if ($rec.Contains('scope') -and $null -ne $rec['scope']) {
            [string]$rec['scope']
        } else { 'project' }
        if ($scope -cnotin $script:Kb2ValidScopes) { throw 'KB2_INVALID_SCOPE' }

        $originProjectId = if ($rec.Contains('originProjectId') -and $null -ne $rec['originProjectId']) {
            [string]$rec['originProjectId']
        } else { $projectId }

        $audience = if ($rec.Contains('audience') -and $null -ne $rec['audience']) {
            @($rec['audience'] | ForEach-Object { [string]$_ })
        } else {
            @("project:$originProjectId", 'role:owner', 'role:lead-ai')
        }

        $review = $rec['review']
        $recordedAt = if ($rec.Contains('recordedAt') -and $null -ne $rec['recordedAt']) {
            ConvertTo-CanonicalUtc $rec['recordedAt']
        } elseif ($null -ne $review -and $review -is [Collections.IDictionary] -and $null -ne $review['at']) {
            ConvertTo-CanonicalUtc $review['at']
        } else {
            '1970-01-01T00:00:00.000Z'
        }

        $validFrom = if ($rec.Contains('validFrom') -and $null -ne $rec['validFrom']) {
            ConvertTo-CanonicalUtc $rec['validFrom']
        } else { $null }
        $validUntil = if ($rec.Contains('validUntil') -and $null -ne $rec['validUntil']) {
            ConvertTo-CanonicalUtc $rec['validUntil']
        } else { $null }
        $recheckAfter = if ($rec.Contains('recheckAfter') -and $null -ne $rec['recheckAfter']) {
            ConvertTo-CanonicalUtc $rec['recheckAfter']
        } else { $null }

        $supersedes = if ($rec.Contains('supersedes') -and $null -ne $rec['supersedes']) { [string]$rec['supersedes'] } else { $null }
        if (-not [string]::IsNullOrWhiteSpace($supersedes) -and -not $seenSupersedes.Add($supersedes)) {
            throw 'KB2_DUPLICATE_SUPERSEDE'
        }
        $supersededBy = if ($rec.Contains('supersededBy') -and $null -ne $rec['supersededBy']) { [string]$rec['supersededBy'] } else { $null }

        $sources = @($rec['sources'] | ForEach-Object { [string]$_ })
        $evidenceIds = if ($rec.Contains('evidenceIds') -and $null -ne $rec['evidenceIds']) {
            @($rec['evidenceIds'] | ForEach-Object { [string]$_ })
        } else { @() }
        $entities = if ($rec.Contains('entities') -and $null -ne $rec['entities']) { @($rec['entities']) } else { @() }
        $relations = if ($rec.Contains('relations') -and $null -ne $rec['relations']) { @($rec['relations']) } else { @() }
        $derivedFrom = if ($rec.Contains('derivedFrom') -and $null -ne $rec['derivedFrom']) { @($rec['derivedFrom']) } else { @() }

        $normalized.Add([pscustomobject]@{
            id              = $id
            kind            = $kind
            title           = $title
            status          = $status
            relPath         = $relPath
            contentSha256   = $actualSha
            byteSize        = $bodyBytes.Length
            bodyMarkdown    = $bodyMd
            originProjectId = $originProjectId
            scope           = $scope
            classification  = $classification
            audience        = $audience
            recordedAt      = $recordedAt
            validFrom       = $validFrom
            validUntil      = $validUntil
            recheckAfter    = $recheckAfter
            supersedes      = $supersedes
            supersededBy    = $supersededBy
            sources         = $sources
            evidenceIds     = $evidenceIds
            entities        = $entities
            relations       = $relations
            derivedFrom     = $derivedFrom
        })
    }

    return [pscustomobject]@{
        projectRoot   = $fullRoot
        schemaVersion = [int]$sv
        projectId     = $projectId
        collectionId  = $collectionId
        catalogSha256 = $catalogSha
        rawDocument         = $doc
        hasExplicitRecordAcl = $hasExplicitRecordAcl
        records             = @($normalized)
    }
}

$script:Kb2Ddl = @'
PRAGMA foreign_keys = ON;

CREATE TABLE index_meta (
    id                INTEGER PRIMARY KEY CHECK (id = 1),
    collection_id     TEXT NOT NULL,
    catalog_sha256    TEXT NOT NULL,
    schema_version    INTEGER NOT NULL DEFAULT 2,
    tokenizer_version TEXT NOT NULL DEFAULT 'unicode61-v1',
    built_at          TEXT NOT NULL,
    state             TEXT NOT NULL CHECK (state IN ('ready','stale','rebuilding','failed'))
);

CREATE TABLE records (
    id                TEXT PRIMARY KEY,
    kind              TEXT NOT NULL CHECK (kind IN (
                          'decision','lesson','reference','research',
                          'fact','experience','observation','mental-model','recipe'
                      )),
    title             TEXT NOT NULL,
    body_markdown     TEXT NOT NULL,
    rel_path          TEXT NOT NULL,
    content_sha256    TEXT NOT NULL,
    byte_size         INTEGER NOT NULL,
    status            TEXT NOT NULL CHECK (status IN ('draft','reviewed','accepted','superseded','withdrawn')),
    origin_project_id TEXT,
    scope             TEXT NOT NULL CHECK (scope IN ('project','portfolio')),
    classification    TEXT NOT NULL CHECK (classification IN (
                          'portfolio-general','internal','project-confidential','restricted'
                      )),
    audience_json     TEXT NOT NULL,
    recorded_at       TEXT NOT NULL,
    valid_from        TEXT,
    valid_until       TEXT,
    recheck_after     TEXT,
    supersedes        TEXT REFERENCES records(id) ON DELETE SET NULL,
    superseded_by     TEXT REFERENCES records(id) ON DELETE SET NULL,
    sources_json      TEXT NOT NULL,
    evidence_json     TEXT NOT NULL,
    is_stale          INTEGER NOT NULL DEFAULT 0 CHECK (is_stale IN (0,1))
);

CREATE INDEX idx_records_acl ON records (classification, scope, origin_project_id, status);
CREATE INDEX idx_records_temporal ON records (valid_from, valid_until, recorded_at);

CREATE TABLE record_audience (
    record_id TEXT NOT NULL REFERENCES records(id) ON DELETE CASCADE,
    principal TEXT NOT NULL,
    PRIMARY KEY (record_id, principal)
);
CREATE INDEX idx_audience_principal ON record_audience (principal, record_id);

CREATE VIRTUAL TABLE records_fts USING fts5(
    id UNINDEXED,
    title,
    body_markdown,
    content='records',
    content_rowid='rowid',
    tokenize='unicode61 remove_diacritics 2 tokenchars ''_-'''
);

CREATE TRIGGER records_ai AFTER INSERT ON records BEGIN
    INSERT INTO records_fts(rowid, id, title, body_markdown)
    VALUES (new.rowid, new.id, new.title, new.body_markdown);
END;

CREATE TRIGGER records_ad AFTER DELETE ON records BEGIN
    INSERT INTO records_fts(records_fts, rowid, id, title, body_markdown)
    VALUES ('delete', old.rowid, old.id, old.title, old.body_markdown);
END;

CREATE TRIGGER records_au AFTER UPDATE ON records BEGIN
    INSERT INTO records_fts(records_fts, rowid, id, title, body_markdown)
    VALUES ('delete', old.rowid, old.id, old.title, old.body_markdown);
    INSERT INTO records_fts(rowid, id, title, body_markdown)
    VALUES (new.rowid, new.id, new.title, new.body_markdown);
END;

CREATE TABLE entities (
    entity_id         TEXT PRIMARY KEY,
    entity_type       TEXT NOT NULL,
    label             TEXT NOT NULL,
    origin_project_id TEXT,
    scope             TEXT NOT NULL CHECK (scope IN ('project','portfolio')),
    classification    TEXT NOT NULL CHECK (classification IN (
                          'portfolio-general','internal','project-confidential','restricted'
                      ))
);

CREATE TABLE relations (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    from_entity_id    TEXT NOT NULL REFERENCES entities(entity_id) ON DELETE CASCADE,
    rel_type          TEXT NOT NULL,
    to_entity_id      TEXT NOT NULL REFERENCES entities(entity_id) ON DELETE CASCADE,
    source_record_id  TEXT NOT NULL REFERENCES records(id) ON DELETE CASCADE,
    valid_from        TEXT,
    valid_until       TEXT,
    UNIQUE (from_entity_id, rel_type, to_entity_id, source_record_id)
);

CREATE INDEX idx_rel_from ON relations (from_entity_id, rel_type, valid_from, valid_until);
CREATE INDEX idx_rel_to ON relations (to_entity_id, rel_type, valid_from, valid_until);

CREATE TABLE mental_models (
    model_key          TEXT PRIMARY KEY,
    record_id          TEXT NOT NULL UNIQUE REFERENCES records(id) ON DELETE CASCADE,
    summary_markdown   TEXT NOT NULL,
    byte_size          INTEGER NOT NULL,
    source_hashes_json TEXT NOT NULL,
    updated_at         TEXT NOT NULL,
    is_stale           INTEGER NOT NULL DEFAULT 0 CHECK (is_stale IN (0,1))
);
'@
