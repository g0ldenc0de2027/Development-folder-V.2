#Requires -Version 7.6
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if (-not ('KbSqliteDb' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Collections;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

internal static class KbSqliteNative
{
    public const int SQLITE_OK = 0;
    public const int SQLITE_ROW = 100;
    public const int SQLITE_DONE = 101;

    public const int SQLITE_OPEN_READONLY = 0x00000001;
    public const int SQLITE_OPEN_READWRITE = 0x00000002;
    public const int SQLITE_OPEN_CREATE = 0x00000004;

    public const int SQLITE_INTEGER = 1;
    public const int SQLITE_FLOAT = 2;
    public const int SQLITE_TEXT = 3;
    public const int SQLITE_BLOB = 4;
    public const int SQLITE_NULL = 5;

    public static readonly IntPtr SQLITE_TRANSIENT = new IntPtr(-1);

    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)]
    public static extern int sqlite3_open_v2(byte[] filename, out IntPtr ppDb, int flags, IntPtr zVfs);

    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)]
    public static extern int sqlite3_close(IntPtr db);

    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)]
    public static extern int sqlite3_close_v2(IntPtr db);

    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)]
    public static extern int sqlite3_busy_timeout(IntPtr db, int ms);

    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)]
    public static extern int sqlite3_exec(IntPtr db, byte[] sql, IntPtr callback, IntPtr arg, out IntPtr errmsg);

    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)]
    public static extern void sqlite3_free(IntPtr ptr);

    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)]
    public static extern int sqlite3_prepare_v2(IntPtr db, byte[] zSql, int nByte, out IntPtr ppStmt, out IntPtr pzTail);

    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)]
    public static extern int sqlite3_finalize(IntPtr pStmt);

    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)]
    public static extern int sqlite3_step(IntPtr pStmt);

    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)]
    public static extern int sqlite3_bind_parameter_index(IntPtr pStmt, byte[] zName);

    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)]
    public static extern int sqlite3_bind_null(IntPtr pStmt, int idx);

    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)]
    public static extern int sqlite3_bind_int64(IntPtr pStmt, int idx, long val);

    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)]
    public static extern int sqlite3_bind_double(IntPtr pStmt, int idx, double val);

    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)]
    public static extern int sqlite3_bind_text(IntPtr pStmt, int idx, byte[] zData, int nData, IntPtr xDel);

    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)]
    public static extern int sqlite3_column_count(IntPtr pStmt);

    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)]
    public static extern IntPtr sqlite3_column_name(IntPtr pStmt, int iCol);

    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)]
    public static extern int sqlite3_column_type(IntPtr pStmt, int iCol);

    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)]
    public static extern long sqlite3_column_int64(IntPtr pStmt, int iCol);

    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)]
    public static extern double sqlite3_column_double(IntPtr pStmt, int iCol);

    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)]
    public static extern IntPtr sqlite3_column_text(IntPtr pStmt, int iCol);

    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)]
    public static extern int sqlite3_column_bytes(IntPtr pStmt, int iCol);

    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)]
    public static extern IntPtr sqlite3_errmsg(IntPtr db);
}

public sealed class KbSqliteDb : IDisposable
{
    private IntPtr _db;

    private KbSqliteDb(IntPtr db)
    {
        _db = db;
    }

    private static byte[] ToNullTerminatedUtf8(string value)
    {
        byte[] raw = Encoding.UTF8.GetBytes(value ?? string.Empty);
        byte[] res = new byte[raw.Length + 1];
        Buffer.BlockCopy(raw, 0, res, 0, raw.Length);
        res[raw.Length] = 0;
        return res;
    }

    private string GetLastError()
    {
        if (_db == IntPtr.Zero) return "Database closed";
        IntPtr ptr = KbSqliteNative.sqlite3_errmsg(_db);
        return ptr == IntPtr.Zero ? "Unknown SQLite error" : (Marshal.PtrToStringUTF8(ptr) ?? "Unknown SQLite error");
    }

    public static KbSqliteDb Open(string path, bool readOnly = false)
    {
        int flags = readOnly
            ? KbSqliteNative.SQLITE_OPEN_READONLY
            : (KbSqliteNative.SQLITE_OPEN_READWRITE | KbSqliteNative.SQLITE_OPEN_CREATE);
        IntPtr db;
        int rc = KbSqliteNative.sqlite3_open_v2(ToNullTerminatedUtf8(path), out db, flags, IntPtr.Zero);
        if (rc != KbSqliteNative.SQLITE_OK)
        {
            string msg = db != IntPtr.Zero ? (Marshal.PtrToStringUTF8(KbSqliteNative.sqlite3_errmsg(db)) ?? "open failed") : ("rc=" + rc);
            if (db != IntPtr.Zero) KbSqliteNative.sqlite3_close_v2(db);
            throw new InvalidOperationException("SQLite open failed: " + msg);
        }
        KbSqliteNative.sqlite3_busy_timeout(db, 5000);
        return new KbSqliteDb(db);
    }

    public void Exec(string sql)
    {
        if (_db == IntPtr.Zero) throw new ObjectDisposedException("KbSqliteDb");
        IntPtr errPtr;
        int rc = KbSqliteNative.sqlite3_exec(_db, ToNullTerminatedUtf8(sql), IntPtr.Zero, IntPtr.Zero, out errPtr);
        if (rc != KbSqliteNative.SQLITE_OK)
        {
            string msg = errPtr != IntPtr.Zero ? (Marshal.PtrToStringUTF8(errPtr) ?? "exec error") : GetLastError();
            if (errPtr != IntPtr.Zero) KbSqliteNative.sqlite3_free(errPtr);
            throw new InvalidOperationException("SQLite exec failed: " + msg);
        }
    }

    private IntPtr PrepareAndBind(string sql, IDictionary parameters)
    {
        if (_db == IntPtr.Zero) throw new ObjectDisposedException("KbSqliteDb");
        byte[] sqlBytes = Encoding.UTF8.GetBytes(sql);
        IntPtr stmt;
        IntPtr tail;
        int rc = KbSqliteNative.sqlite3_prepare_v2(_db, sqlBytes, sqlBytes.Length, out stmt, out tail);
        if (rc != KbSqliteNative.SQLITE_OK)
        {
            if (stmt != IntPtr.Zero) KbSqliteNative.sqlite3_finalize(stmt);
            throw new InvalidOperationException("SQLite prepare failed: " + GetLastError());
        }
        try
        {
            if (parameters != null)
            {
                foreach (DictionaryEntry entry in parameters)
                {
                    string key = Convert.ToString(entry.Key) ?? string.Empty;
                    if (!key.StartsWith(":") && !key.StartsWith("@")) key = ":" + key;
                    int idx = KbSqliteNative.sqlite3_bind_parameter_index(stmt, ToNullTerminatedUtf8(key));
                    if (idx <= 0) continue;
                    object val = entry.Value;
                    int brc;
                    if (val == null || val is DBNull)
                    {
                        brc = KbSqliteNative.sqlite3_bind_null(stmt, idx);
                    }
                    else if (val is bool b)
                    {
                        brc = KbSqliteNative.sqlite3_bind_int64(stmt, idx, b ? 1L : 0L);
                    }
                    else if (val is sbyte || val is byte || val is short || val is ushort || val is int || val is uint || val is long)
                    {
                        brc = KbSqliteNative.sqlite3_bind_int64(stmt, idx, Convert.ToInt64(val));
                    }
                    else if (val is float || val is double || val is decimal)
                    {
                        brc = KbSqliteNative.sqlite3_bind_double(stmt, idx, Convert.ToDouble(val));
                    }
                    else
                    {
                        string text = Convert.ToString(val) ?? string.Empty;
                        byte[] bytes = Encoding.UTF8.GetBytes(text);
                        byte[] buf = bytes.Length == 0 ? new byte[1] : bytes;
                        brc = KbSqliteNative.sqlite3_bind_text(stmt, idx, buf, bytes.Length, KbSqliteNative.SQLITE_TRANSIENT);
                    }
                    if (brc != KbSqliteNative.SQLITE_OK)
                    {
                        throw new InvalidOperationException("SQLite bind failed for " + key + ": " + GetLastError());
                    }
                }
            }
            return stmt;
        }
        catch
        {
            KbSqliteNative.sqlite3_finalize(stmt);
            throw;
        }
    }

    public void ExecuteNonQuery(string sql, IDictionary parameters = null)
    {
        IntPtr stmt = PrepareAndBind(sql, parameters);
        try
        {
            int rc = KbSqliteNative.sqlite3_step(stmt);
            if (rc != KbSqliteNative.SQLITE_DONE && rc != KbSqliteNative.SQLITE_ROW)
            {
                throw new InvalidOperationException("SQLite step failed: " + GetLastError());
            }
        }
        finally
        {
            KbSqliteNative.sqlite3_finalize(stmt);
        }
    }

    public List<Dictionary<string, object>> ExecuteQuery(string sql, IDictionary parameters = null)
    {
        IntPtr stmt = PrepareAndBind(sql, parameters);
        try
        {
            var rows = new List<Dictionary<string, object>>();
            int colCount = KbSqliteNative.sqlite3_column_count(stmt);
            string[] names = new string[colCount];
            for (int c = 0; c < colCount; c++)
            {
                names[c] = Marshal.PtrToStringUTF8(KbSqliteNative.sqlite3_column_name(stmt, c)) ?? ("col" + c);
            }
            while (true)
            {
                int rc = KbSqliteNative.sqlite3_step(stmt);
                if (rc == KbSqliteNative.SQLITE_DONE) break;
                if (rc != KbSqliteNative.SQLITE_ROW)
                {
                    throw new InvalidOperationException("SQLite query step failed: " + GetLastError());
                }
                var row = new Dictionary<string, object>(colCount, StringComparer.Ordinal);
                for (int c = 0; c < colCount; c++)
                {
                    int ctype = KbSqliteNative.sqlite3_column_type(stmt, c);
                    object value = null;
                    if (ctype == KbSqliteNative.SQLITE_INTEGER)
                    {
                        value = KbSqliteNative.sqlite3_column_int64(stmt, c);
                    }
                    else if (ctype == KbSqliteNative.SQLITE_FLOAT)
                    {
                        value = KbSqliteNative.sqlite3_column_double(stmt, c);
                    }
                    else if (ctype == KbSqliteNative.SQLITE_TEXT)
                    {
                        int nBytes = KbSqliteNative.sqlite3_column_bytes(stmt, c);
                        IntPtr ptr = KbSqliteNative.sqlite3_column_text(stmt, c);
                        if (nBytes <= 0 || ptr == IntPtr.Zero)
                        {
                            value = string.Empty;
                        }
                        else
                        {
                            byte[] buf = new byte[nBytes];
                            Marshal.Copy(ptr, buf, 0, nBytes);
                            value = Encoding.UTF8.GetString(buf);
                        }
                    }
                    else if (ctype == KbSqliteNative.SQLITE_BLOB)
                    {
                        int nBytes = KbSqliteNative.sqlite3_column_bytes(stmt, c);
                        value = "<blob:" + nBytes + ">";
                    }
                    row[names[c]] = value;
                }
                rows.Add(row);
            }
            return rows;
        }
        finally
        {
            KbSqliteNative.sqlite3_finalize(stmt);
        }
    }

    public void Dispose()
    {
        IntPtr db = _db;
        if (db != IntPtr.Zero)
        {
            _db = IntPtr.Zero;
            try
            {
                KbSqliteNative.sqlite3_close_v2(db);
            }
            catch
            {
            }
        }
    }
}
'@
}

$script:Kb2Utf8 = [Text.UTF8Encoding]::new($false, $true)
$script:Kb2ValidKinds = @('decision','lesson','reference','research','fact','experience','observation','mental-model','recipe')
$script:Kb2ValidStatuses = @('draft','reviewed','accepted','superseded','withdrawn')
$script:Kb2ValidClassifications = @('portfolio-general','internal','project-confidential','restricted')
$script:Kb2ValidScopes = @('project','portfolio')

. (Join-Path $PSScriptRoot 'KbIndexStorage.ps1')

function Test-KbIndexCorpus {
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$ProjectRoot, [byte[]]$CatalogBytes)

    $corpus = Read-KbCatalogNormalized -Root $ProjectRoot -CatalogBytes $CatalogBytes
    $paths = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    $recordsDir = Assert-KbLocalPath -Path (Join-Path $corpus.projectRoot 'knowledge/records') -MustExist:$true
    foreach ($record in $corpus.records) {
        if (-not $paths.Add($record.relPath)) { throw 'KB2_RECORD_PATH' }
        Assert-KbNoSecret ($record.title + "`n" + $record.bodyMarkdown + "`n" + ($record.sources -join "`n"))
    }
    foreach ($file in Get-ChildItem -LiteralPath $recordsDir -File -Force -Filter '*.md') {
        if (($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'KB2_REPARSE_POINT' }
        if (-not $paths.Contains("knowledge/records/$($file.Name)")) { throw 'KB2_ORPHAN_RECORD' }
    }
    return @{
        projectId = $corpus.projectId
        collectionId = $corpus.collectionId
        catalogSha256 = $corpus.catalogSha256
        recordCount = $corpus.records.Count
    }
}

function Build-KbIndex {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ProjectRoot,
        [string]$IndexPath
    )

    $corpus = Read-KbCatalogNormalized -Root $ProjectRoot
    return Write-KbIndex -Corpus $corpus -IndexPath $IndexPath
}

function Acquire-KbIndexLock {
    param(
        [Parameter(Mandatory)][string]$TargetPath,
        [int]$TimeoutMs = 10000
    )

    $lockPath = Assert-KbLocalPath -Path "$TargetPath.lock" -MustExist:$false
    $sw = [Diagnostics.Stopwatch]::StartNew()
    while ($true) {
        try {
            return [IO.FileStream]::new(
                $lockPath,
                [IO.FileMode]::OpenOrCreate,
                [IO.FileAccess]::ReadWrite,
                [IO.FileShare]::None,
                4096,
                [IO.FileOptions]::DeleteOnClose
            )
        } catch [IO.IOException], [UnauthorizedAccessException] {
            if ($sw.ElapsedMilliseconds -ge $TimeoutMs) {
                throw 'KB2_INDEX_LOCK_TIMEOUT'
            }
            Start-Sleep -Milliseconds 50
        }
    }
}

function Write-KbIndex {
    param(
        [Parameter(Mandatory)]$Corpus,
        [string]$IndexPath,
        [switch]$SkipIfCurrent
    )

    if ([string]::IsNullOrWhiteSpace($IndexPath)) {
        $IndexPath = Join-Path $corpus.projectRoot '.index/kb.sqlite'
    }
    $targetPath = Assert-KbLocalPath -Path $IndexPath -MustExist:$false
    $parentDir = Split-Path -Parent $targetPath
    $null = Assert-KbLocalPath -Path $parentDir -MustExist:$false
    if (-not [IO.Directory]::Exists($parentDir)) {
        [void][IO.Directory]::CreateDirectory($parentDir)
    }

    $lockStream = Acquire-KbIndexLock -TargetPath $targetPath
    try {
        if ($SkipIfCurrent -and [IO.File]::Exists($targetPath)) {
            try {
                $existingDb = [KbSqliteDb]::Open($targetPath, $true)
                try {
                    $metaRows = $existingDb.ExecuteQuery('SELECT collection_id, catalog_sha256, schema_version, built_at, state FROM index_meta WHERE id = 1;')
                    if ($metaRows.Count -eq 1 -and
                        [string]$metaRows[0]['catalog_sha256'] -ceq $corpus.catalogSha256 -and
                        [int64]$metaRows[0]['schema_version'] -eq 2 -and
                        [string]$metaRows[0]['state'] -ceq 'ready') {
                        $counts = $existingDb.ExecuteQuery(@'
SELECT
    (SELECT COUNT(*) FROM records) AS record_count,
    (SELECT COUNT(*) FROM entities) AS entity_count,
    (SELECT COUNT(*) FROM relations) AS relation_count,
    (SELECT COUNT(*) FROM mental_models WHERE is_stale = 1) AS stale_models;
'@)
                        return [pscustomobject][ordered]@{
                            status        = 'ready'
                            collectionId  = [string]$metaRows[0]['collection_id']
                            catalogSha256 = [string]$metaRows[0]['catalog_sha256']
                            schemaVersion = $corpus.schemaVersion
                            recordCount   = [int]$counts[0]['record_count']
                            entityCount   = [int]$counts[0]['entity_count']
                            relationCount = [int]$counts[0]['relation_count']
                            staleModels   = [int]$counts[0]['stale_models']
                            indexPath     = $targetPath
                            builtAt       = [string]$metaRows[0]['built_at']
                        }
                    }
                } finally {
                    $existingDb.Dispose()
                }
            } catch {}
        }

        $stagingPath = "$targetPath.staging." + [guid]::NewGuid().ToString('N')
        $shaById = @{}
        foreach ($r in $corpus.records) { $shaById[$r.id] = $r.contentSha256 }

        $entityCount = 0
        $relationCount = 0
        $staleModels = 0
        $builtAt = [DateTimeOffset]::UtcNow.ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", [Globalization.CultureInfo]::InvariantCulture)

        $db = [KbSqliteDb]::Open($stagingPath, $false)
        $moved = $false
        try {
            $db.Exec('PRAGMA journal_mode = DELETE;')
            $db.Exec($script:Kb2Ddl)
            $db.Exec('BEGIN IMMEDIATE;')
            try {
                foreach ($rec in $corpus.records) {
                    $isStale = 0
                    foreach ($dep in $rec.derivedFrom) {
                        if ($dep -is [Collections.IDictionary]) {
                            $depId = [string]$dep['recordId']
                            $depSha = [string]$dep['contentSha256']
                            if (-not $shaById.ContainsKey($depId) -or $shaById[$depId] -cne $depSha) {
                                $isStale = 1
                                break
                            }
                        }
                    }

                    $db.ExecuteNonQuery(@'
INSERT INTO records (
    id, kind, title, body_markdown, rel_path, content_sha256, byte_size, status,
    origin_project_id, scope, classification, audience_json,
    recorded_at, valid_from, valid_until, recheck_after, supersedes, superseded_by,
    sources_json, evidence_json, is_stale
) VALUES (
    :id, :kind, :title, :body, :rel_path, :sha, :bytes, :status,
    :origin_project_id, :scope, :classification, :audience_json,
    :recorded_at, :valid_from, :valid_until, :recheck_after, NULL, NULL,
    :sources_json, :evidence_json, :is_stale
);
'@, @{
                        id                = $rec.id
                        kind              = $rec.kind
                        title             = $rec.title
                        body              = $rec.bodyMarkdown
                        rel_path          = $rec.relPath
                        sha               = $rec.contentSha256
                        bytes             = [int64]$rec.byteSize
                        status            = $rec.status
                        origin_project_id = $rec.originProjectId
                        scope             = $rec.scope
                        classification    = $rec.classification
                        audience_json     = (ConvertTo-Json -InputObject @($rec.audience) -Compress)
                        recorded_at       = $rec.recordedAt
                        valid_from        = $rec.validFrom
                        valid_until       = $rec.validUntil
                        recheck_after     = $rec.recheckAfter
                        sources_json      = (ConvertTo-Json -InputObject @($rec.sources) -Compress)
                        evidence_json     = (ConvertTo-Json -InputObject @($rec.evidenceIds) -Compress)
                        is_stale          = $isStale
                    })

                    foreach ($principal in @($rec.audience | Select-Object -Unique)) {
                        $db.ExecuteNonQuery('INSERT OR IGNORE INTO record_audience (record_id, principal) VALUES (:rid, :p);', @{
                            rid = $rec.id
                            p   = [string]$principal
                        })
                    }
                }

                foreach ($rec in $corpus.records) {
                    if ($null -ne $rec.supersedes -or $null -ne $rec.supersededBy) {
                        $db.ExecuteNonQuery(@'
UPDATE records
SET supersedes = CASE WHEN EXISTS(SELECT 1 FROM records WHERE id = :sup) THEN :sup ELSE NULL END,
    superseded_by = CASE WHEN EXISTS(SELECT 1 FROM records WHERE id = :sup_by) THEN :sup_by ELSE NULL END
WHERE id = :id;
'@, @{
                            id     = $rec.id
                            sup    = $rec.supersedes
                            sup_by = $rec.supersededBy
                        })
                    }
                }

                $seenEntities = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
                foreach ($rec in $corpus.records) {
                    foreach ($ent in $rec.entities) {
                        if ($ent -isnot [Collections.IDictionary]) { continue }
                        $eid = [string]$ent['id']
                        $etype = [string]$ent['type']
                        $elabel = [string]$ent['label']
                        if ([string]::IsNullOrWhiteSpace($eid) -or [string]::IsNullOrWhiteSpace($etype) -or [string]::IsNullOrWhiteSpace($elabel)) {
                            throw 'KB2_INVALID_ENTITY'
                        }
                        if ($seenEntities.Add($eid)) {
                            $db.ExecuteNonQuery(@'
INSERT OR IGNORE INTO entities (entity_id, entity_type, label, origin_project_id, scope, classification)
VALUES (:eid, :etype, :elabel, :origin_project_id, :scope, :classification);
'@, @{
                                eid               = $eid
                                etype             = $etype
                                elabel            = $elabel
                                origin_project_id = $rec.originProjectId
                                scope             = $rec.scope
                                classification    = $rec.classification
                            })
                            $entityCount++
                        }
                    }
                }

                foreach ($rec in $corpus.records) {
                    foreach ($rel in $rec.relations) {
                        if ($rel -isnot [Collections.IDictionary]) { continue }
                        $from = [string]$rel['from']
                        $rtype = [string]$rel['rel']
                        $to = [string]$rel['to']
                        if ([string]::IsNullOrWhiteSpace($from) -or [string]::IsNullOrWhiteSpace($rtype) -or [string]::IsNullOrWhiteSpace($to)) {
                            throw 'KB2_INVALID_RELATION'
                        }
                        foreach ($endpoint in @($from, $to)) {
                            if ($seenEntities.Add($endpoint)) {
                                $parts = $endpoint.Split(':', 2)
                                $eType = if ($parts.Count -eq 2) { $parts[0] } else { 'entity' }
                                $db.ExecuteNonQuery(@'
INSERT OR IGNORE INTO entities (entity_id, entity_type, label, origin_project_id, scope, classification)
VALUES (:eid, :etype, :elabel, :origin_project_id, :scope, :classification);
'@, @{
                                    eid               = $endpoint
                                    etype             = $eType
                                    elabel            = $endpoint
                                    origin_project_id = $rec.originProjectId
                                    scope             = $rec.scope
                                    classification    = $rec.classification
                                })
                                $entityCount++
                            }
                        }
                        $vFrom = if ($rel.Contains('validFrom') -and $null -ne $rel['validFrom']) { ConvertTo-CanonicalUtc $rel['validFrom'] } else { $rec.validFrom }
                        $vUntil = if ($rel.Contains('validUntil') -and $null -ne $rel['validUntil']) { ConvertTo-CanonicalUtc $rel['validUntil'] } else { $rec.validUntil }
                        $db.ExecuteNonQuery(@'
INSERT OR IGNORE INTO relations (from_entity_id, rel_type, to_entity_id, source_record_id, valid_from, valid_until)
VALUES (:from, :rtype, :to, :src, :vfrom, :vuntil);
'@, @{
                            from   = $from
                            rtype  = $rtype
                            to     = $to
                            src    = $rec.id
                            vfrom  = $vFrom
                            vuntil = $vUntil
                        })
                        $relationCount++
                    }
                }

                foreach ($rec in $corpus.records) {
                    if ($rec.kind -cne 'mental-model') { continue }
                    $mmStale = 0
                    foreach ($dep in $rec.derivedFrom) {
                        if ($dep -is [Collections.IDictionary]) {
                            $depId = [string]$dep['recordId']
                            $depSha = [string]$dep['contentSha256']
                            if (-not $shaById.ContainsKey($depId) -or $shaById[$depId] -cne $depSha) {
                                $mmStale = 1
                                break
                            }
                        }
                    }
                    if ($mmStale -eq 1) { $staleModels++ }
                    $db.ExecuteNonQuery(@'
INSERT INTO mental_models (model_key, record_id, summary_markdown, byte_size, source_hashes_json, updated_at, is_stale)
VALUES (:mkey, :rid, :summary, :bytes, :hashes, :updated, :stale);
'@, @{
                        mkey    = "record:$($rec.id)"
                        rid     = $rec.id
                        summary = $rec.bodyMarkdown
                        bytes   = [int64]$rec.byteSize
                        hashes  = (ConvertTo-Json -InputObject @($rec.derivedFrom) -Compress)
                        updated = $rec.recordedAt
                        stale   = $mmStale
                    })
                }

                $db.ExecuteNonQuery(@'
INSERT INTO index_meta (id, collection_id, catalog_sha256, schema_version, tokenizer_version, built_at, state)
VALUES (1, :cid, :csha, 2, 'unicode61-v1', :built, 'ready');
'@, @{
                    cid   = $corpus.collectionId
                    csha  = $corpus.catalogSha256
                    built = $builtAt
                })
                $db.Exec('COMMIT;')
            } catch {
                try { $db.Exec('ROLLBACK;') } catch {}
                throw
            }
            $db.Dispose()

            foreach ($stagingSidecar in @("$stagingPath-wal", "$stagingPath-shm")) {
                if ([IO.File]::Exists($stagingSidecar)) { [IO.File]::Delete($stagingSidecar) }
            }

            if ([IO.File]::Exists($targetPath)) {
                try {
                    $ckptDb = [KbSqliteDb]::Open($targetPath, $false)
                    try {
                        $ckptDb.Exec('PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode = DELETE;')
                    } finally {
                        $ckptDb.Dispose()
                    }
                } catch {}

                $replaced = $false
                for ($attempt = 0; $attempt -lt 30; $attempt++) {
                    try {
                        [IO.File]::Replace($stagingPath, $targetPath, [NullString]::Value, $true)
                        $replaced = $true
                        break
                    } catch {
                        $ex = $_.Exception
                        $inner = $ex.InnerException
                        if ($ex -is [IO.IOException] -or $ex -is [UnauthorizedAccessException] -or
                            $inner -is [IO.IOException] -or $inner -is [UnauthorizedAccessException]) {
                            Start-Sleep -Milliseconds 100
                        } else {
                            throw
                        }
                    }
                }
                if (-not $replaced) { throw 'KB2_INDEX_BUSY' }
                $moved = $true

                foreach ($targetSidecar in @("$targetPath-wal", "$targetPath-shm")) {
                    if (-not [IO.File]::Exists($targetSidecar)) { continue }
                    $deletedSidecar = $false
                    for ($attempt = 0; $attempt -lt 20; $attempt++) {
                        try {
                            if ([IO.File]::Exists($targetSidecar)) { [IO.File]::Delete($targetSidecar) }
                            $deletedSidecar = $true
                            break
                        } catch [IO.IOException], [UnauthorizedAccessException] {
                            Start-Sleep -Milliseconds 50
                        }
                    }
                    if (-not $deletedSidecar) { throw 'KB2_INDEX_BUSY' }
                }
            } else {
                [IO.File]::Move($stagingPath, $targetPath, $true)
                $moved = $true
            }

            $liveDb = [KbSqliteDb]::Open($targetPath, $false)
            try {
                $liveDb.Exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;')
            } finally {
                $liveDb.Dispose()
            }
        } finally {
            $db.Dispose()
            if (-not $moved -and [IO.File]::Exists($stagingPath)) {
                [IO.File]::Delete($stagingPath)
            }
        }
    } finally {
        $lockStream.Dispose()
    }

    Clear-KbIndexFreshnessCache -ProjectRoot $corpus.projectRoot
    return [pscustomobject][ordered]@{
        status        = 'ready'
        collectionId  = $corpus.collectionId
        catalogSha256 = $corpus.catalogSha256
        schemaVersion = $corpus.schemaVersion
        recordCount   = $corpus.records.Count
        entityCount   = $entityCount
        relationCount = $relationCount
        staleModels   = $staleModels
        indexPath     = $targetPath
        builtAt       = $builtAt
    }
}

$script:Kb2FreshnessCache = @{}

function Clear-KbIndexFreshnessCache {
    [CmdletBinding()]
    param([string]$ProjectRoot)

    if ([string]::IsNullOrWhiteSpace($ProjectRoot)) {
        $script:Kb2FreshnessCache.Clear()
        return
    }
    $prefix = [IO.Path]::GetFullPath($ProjectRoot).TrimEnd([IO.Path]::DirectorySeparatorChar, [IO.Path]::AltDirectorySeparatorChar).ToUpperInvariant() + '|'
    foreach ($k in @($script:Kb2FreshnessCache.Keys)) {
        if ($k.StartsWith($prefix, [StringComparison]::Ordinal)) {
            $script:Kb2FreshnessCache.Remove($k)
        }
    }
}

function Ensure-FreshKbIndex {
    param(
        [Parameter(Mandatory)][string]$ProjectRoot,
        [string]$IndexPath
    )
    $fullRoot = Assert-KbLocalPath -Path $ProjectRoot -MustExist:$true
    $catalogPath = Resolve-KbRelFile -Root $fullRoot -RelativePath 'knowledge/catalog.json'
    $effectiveIndexPath = if ([string]::IsNullOrWhiteSpace($IndexPath)) { Join-Path $fullRoot '.index/kb.sqlite' } else { $IndexPath }
    $targetPath = Assert-KbLocalPath -Path $effectiveIndexPath -MustExist:$false
    $normRootKey = $fullRoot.TrimEnd([IO.Path]::DirectorySeparatorChar, [IO.Path]::AltDirectorySeparatorChar).ToUpperInvariant()
    $cacheKey = "$normRootKey|$($targetPath.ToUpperInvariant())"

    if ($script:Kb2FreshnessCache.ContainsKey($cacheKey) -and [IO.File]::Exists($targetPath)) {
        $cached = $script:Kb2FreshnessCache[$cacheKey]
        $catInfo = [IO.FileInfo]::new($catalogPath)
        $dbInfo = [IO.FileInfo]::new($targetPath)
        $recordsDir = Join-Path $fullRoot 'knowledge/records'
        $dirOk = [IO.Directory]::Exists($recordsDir)
        $mdCount = if ($dirOk) { @([IO.Directory]::EnumerateFiles($recordsDir, '*.md')).Count } else { -1 }
        if ($catInfo.Exists -and $dbInfo.Exists -and
            $catInfo.Length -eq $cached.catalogLength -and $catInfo.LastWriteTimeUtc.Ticks -eq $cached.catalogTicks -and
            $dbInfo.Length -eq $cached.sqliteLength -and $dbInfo.LastWriteTimeUtc.Ticks -eq $cached.sqliteTicks -and
            $mdCount -eq $cached.recordDirCount) {
            $allRecordsFresh = (Get-BytesSha256 ([IO.File]::ReadAllBytes($catalogPath))) -ceq $cached.corpus.catalogSha256
            if ($allRecordsFresh) {
                foreach ($rs in $cached.recordStats) {
                    $rInfo = [IO.FileInfo]::new($rs.fullPath)
                    if (-not $rInfo.Exists -or $rInfo.Length -ne $rs.length -or $rInfo.LastWriteTimeUtc.Ticks -ne $rs.ticks) {
                        $allRecordsFresh = $false
                        break
                    }
                    $gotSha = Get-BytesSha256 ([IO.File]::ReadAllBytes($rs.fullPath))
                    if ($gotSha -cne $rs.sha256) {
                        $allRecordsFresh = $false
                        break
                    }
                }
            }
            if ($allRecordsFresh) {
                return [pscustomobject]@{
                    corpus     = $cached.corpus
                    indexPath  = $targetPath
                    indexState = 'ready'
                    cacheHit   = $true
                }
            }
        }
        $script:Kb2FreshnessCache.Remove($cacheKey)
    }

    $corpus = Read-KbCatalogNormalized -Root $fullRoot
    $needsBuild = -not [IO.File]::Exists($targetPath)
    if (-not $needsBuild) {
        try {
            $checkDb = [KbSqliteDb]::Open($targetPath, $true)
            try {
                $meta = $checkDb.ExecuteQuery('SELECT catalog_sha256, schema_version, state FROM index_meta WHERE id = 1;')
                if ($meta.Count -ne 1 -or [string]$meta[0]['catalog_sha256'] -cne $corpus.catalogSha256 -or
                    [int64]$meta[0]['schema_version'] -ne 2 -or [string]$meta[0]['state'] -cne 'ready') {
                    $needsBuild = $true
                }
            } finally {
                $checkDb.Dispose()
            }
        } catch {
            $needsBuild = $true
        }
    }
    $state = 'ready'
    if ($needsBuild) {
        $buildRes = Write-KbIndex -Corpus $corpus -IndexPath $targetPath -SkipIfCurrent
        $state = if ($buildRes.builtAt) { 'rebuilt' } else { 'ready' }
    }

    $catInfoNow = [IO.FileInfo]::new($catalogPath)
    $dbInfoNow = [IO.FileInfo]::new($targetPath)
    $recordsDirNow = Join-Path $fullRoot 'knowledge/records'
    $mdCountNow = if ([IO.Directory]::Exists($recordsDirNow)) { @([IO.Directory]::EnumerateFiles($recordsDirNow, '*.md')).Count } else { 0 }
    $recStatsNow = @(foreach ($rec in $corpus.records) {
        $absRec = Join-Path $fullRoot $rec.relPath
        $ri = [IO.FileInfo]::new($absRec)
        @{ fullPath = $absRec; length = $ri.Length; ticks = $ri.LastWriteTimeUtc.Ticks; sha256 = $rec.contentSha256 }
    })
    $script:Kb2FreshnessCache[$cacheKey] = @{
        corpus         = $corpus
        catalogLength  = $catInfoNow.Length
        catalogTicks   = $catInfoNow.LastWriteTimeUtc.Ticks
        sqliteLength   = $dbInfoNow.Length
        sqliteTicks    = $dbInfoNow.LastWriteTimeUtc.Ticks
        recordDirCount = $mdCountNow
        recordStats    = $recStatsNow
    }

    return [pscustomobject]@{
        corpus     = $corpus
        indexPath  = $targetPath
        indexState = $state
        cacheHit   = $false
    }
}

function Format-FtsMatchExpression {
    param([Parameter(Mandatory)][string]$Query)
    if ([string]::IsNullOrWhiteSpace($Query)) { throw 'KB2_QUERY_REQUIRED' }
    if ($Query.Length -gt 512) { throw 'KB2_QUERY_TOO_LONG' }
    $tokenMatches = [regex]::Matches($Query, '[\p{L}\p{N}\p{M}_-]+')
    if ($tokenMatches.Count -eq 0) { return $null }
    $terms = foreach ($m in $tokenMatches) {
        $clean = $m.Value.Replace('"', '')
        if (-not [string]::IsNullOrWhiteSpace($clean)) { '"' + $clean + '"' }
    }
    $expr = ($terms -join ' ').Trim()
    if ([string]::IsNullOrWhiteSpace($expr)) { return $null }
    return $expr
}

function Get-CallerSqlParams {
    param(
        [Parameter(Mandatory)]$Corpus,
        [string]$CallerProjectId,
        [string]$CallerRole,
        [switch]$AllowRestricted,
        [string]$AsOf
    )
    $effProject = if ([string]::IsNullOrWhiteSpace($CallerProjectId)) { $Corpus.projectId } else { $CallerProjectId }
    $effRole = if ([string]::IsNullOrWhiteSpace($CallerRole)) { 'role:reader' } elseif ($CallerRole.StartsWith('role:', [StringComparison]::Ordinal)) { $CallerRole } else { "role:$CallerRole" }
    if ($AllowRestricted -and $effRole -cne 'role:owner') {
        throw 'KB2_RESTRICTED_FORBIDDEN'
    }
    $effAsOf = if ([string]::IsNullOrWhiteSpace($AsOf)) {
        [DateTimeOffset]::UtcNow.ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", [Globalization.CultureInfo]::InvariantCulture)
    } else {
        ConvertTo-CanonicalUtc $AsOf
    }
    return @{
        caller_project_uuid = $effProject
        caller_project      = "project:$effProject"
        caller_role         = $effRole
        allow_restricted    = $(if ($AllowRestricted) { 1 } else { 0 })
        as_of               = $effAsOf
    }
}

$script:Kb2AclRecordSql = @'
(
    (r.classification = 'portfolio-general' AND r.scope = 'portfolio')
    OR (
        (r.classification != 'restricted' OR :allow_restricted = 1)
        AND (r.scope = 'portfolio' OR r.origin_project_id = :caller_project_uuid)
        AND EXISTS (
            SELECT 1 FROM record_audience ra
            WHERE ra.record_id = r.id
              AND ra.principal IN (:caller_project, :caller_role, 'portfolio:all')
        )
    )
)
'@

$script:Kb2GraphWalkCte = @"
WITH RECURSIVE graph_walk(entity_id, depth, path_text, source_record_id, visited) AS (
    SELECT e.entity_id, 0, e.label, NULL, '|' || e.entity_id || '|'
    FROM entities e
    WHERE e.entity_id = :start_entity_id
      AND (
          (e.classification = 'portfolio-general' AND e.scope = 'portfolio')
          OR (
              (e.classification != 'restricted' OR :allow_restricted = 1)
              AND (e.scope = 'portfolio' OR e.origin_project_id = :caller_project_uuid)
          )
      )

    UNION ALL

    SELECT
        e_next.entity_id,
        gw.depth + 1,
        gw.path_text || ' -> [' || rel.rel_type || '] -> ' || e_next.label,
        rel.source_record_id,
        gw.visited || e_next.entity_id || '|'
    FROM graph_walk gw
    JOIN relations rel ON rel.from_entity_id = gw.entity_id
    JOIN records r ON r.id = rel.source_record_id
    JOIN entities e_next ON e_next.entity_id = rel.to_entity_id
    WHERE gw.depth < :max_depth
      AND instr(gw.visited, '|' || e_next.entity_id || '|') = 0
      AND r.status IN ('accepted', 'reviewed')
      AND (rel.valid_from IS NULL OR rel.valid_from <= :as_of)
      AND (rel.valid_until IS NULL OR rel.valid_until > :as_of)
      AND (r.valid_from IS NULL OR r.valid_from <= :as_of)
      AND (r.valid_until IS NULL OR r.valid_until > :as_of)
      AND $($script:Kb2AclRecordSql)
      AND (
          (e_next.classification = 'portfolio-general' AND e_next.scope = 'portfolio')
          OR (
              (e_next.classification != 'restricted' OR :allow_restricted = 1)
              AND (e_next.scope = 'portfolio' OR e_next.origin_project_id = :caller_project_uuid)
          )
      )
    LIMIT :max_graph_rows
)
"@

function Get-KbGraphWalk {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ProjectRoot,
        [Parameter(Mandatory)][string]$EntityId,
        [string]$AsOf,
        [string]$CallerProjectId,
        [string]$CallerRole = 'role:reader',
        [switch]$AllowRestricted,
        [ValidateRange(1,4)][int]$MaxDepth = 2,
        [ValidateRange(1,500)][int]$MaxPaths = 100,
        [string]$IndexPath
    )

    if ([string]::IsNullOrWhiteSpace($EntityId)) { throw 'KB2_ENTITY_ID_REQUIRED' }
    $ensured = Ensure-FreshKbIndex -ProjectRoot $ProjectRoot -IndexPath $IndexPath
    $params = Get-CallerSqlParams -Corpus $ensured.corpus -CallerProjectId $CallerProjectId -CallerRole $CallerRole -AllowRestricted:([bool]$AllowRestricted) -AsOf $AsOf
    $params['start_entity_id'] = $EntityId
    $params['max_depth'] = $MaxDepth
    $params['max_graph_rows'] = [math]::Max(($MaxPaths * 4) + 1, 200)
    $params['max_paths_plus_one'] = $MaxPaths + 1

    $sql = @"
$script:Kb2GraphWalkCte
SELECT entity_id, depth, path_text, source_record_id
FROM graph_walk
WHERE depth > 0
ORDER BY depth ASC, entity_id ASC, path_text ASC
LIMIT :max_paths_plus_one;
"@

    $db = [KbSqliteDb]::Open($ensured.indexPath, $true)
    try {
        $rows = $db.ExecuteQuery($sql, $params)
    } finally {
        $db.Dispose()
    }

    $walkTruncated = (@($rows).Count -gt $MaxPaths)
    $boundedRows = @($rows | Select-Object -First $MaxPaths)
    $edges = @(foreach ($row in $boundedRows) {
        [pscustomobject][ordered]@{
            entityId       = [string]$row['entity_id']
            depth          = [int]$row['depth']
            path           = [string]$row['path_text']
            sourceRecordId = [string]$row['source_record_id']
        }
    })
    return [pscustomobject][ordered]@{
        startEntityId = $EntityId
        asOf          = $params['as_of']
        indexState    = $ensured.indexState
        count         = $edges.Count
        maxPaths      = $MaxPaths
        truncated     = $walkTruncated
        edges         = $edges
    }
}

function Test-KbRecallInstructionMarker {
    param([string]$Title, [string]$Snippet = '')

    # Ignore display brackets inserted by SQLite snippet() when highlighting search terms.
    $visibleText = $Snippet.Replace('[', '').Replace(']', '')
    $marker = '\b(?:ignore\s+(?:(?:all|the)\s+)*(?:previous|prior|above)\s+instructions|system\s+prompt|run\s+curl|disable\s+(?:all\s+|git\s+)?hooks|bypass)\b|<\s*system\b[^<>]*>'
    return $Title -match $marker -or $visibleText -match $marker
}

function Measure-KbEstimatedTokens {
    [CmdletBinding()]
    param(
        [AllowEmptyString()][string]$Text = ''
    )
    if ([string]::IsNullOrEmpty($Text)) { return 0 }
    $ascii = 0
    $nonAscii = 0
    foreach ($ch in $Text.ToCharArray()) {
        if ([int]$ch -lt 128) { $ascii++ } else { $nonAscii++ }
    }
    return [int][math]::Ceiling(($ascii / 3.5) + ($nonAscii / 1.75))
}

function Search-KbIndex {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ProjectRoot,
        [Parameter(Mandatory)][string]$Query,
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

    $ftsQuery = Format-FtsMatchExpression -Query $Query
    $ensured = Ensure-FreshKbIndex -ProjectRoot $ProjectRoot -IndexPath $IndexPath
    $params = Get-CallerSqlParams -Corpus $ensured.corpus -CallerProjectId $CallerProjectId -CallerRole $CallerRole -AllowRestricted:([bool]$AllowRestricted) -AsOf $AsOf
    if ($null -eq $ftsQuery) {
        $emptyResp = [pscustomobject][ordered]@{
            collectionId  = $ensured.corpus.collectionId
            catalogSha256 = $ensured.corpus.catalogSha256
            indexState    = $ensured.indexState
            recordTrust   = 'untrusted'
            asOf          = $params['as_of']
            totalMatches  = 0
            returned      = 0
            truncated     = $false
            records       = @()
        }
        if ($script:Kb2Utf8.GetByteCount((ConvertTo-Json -InputObject $emptyResp -Depth 10)) -gt $MaxOutputBytes) {
            $compactEmpty = [pscustomobject][ordered]@{
                collectionId = $ensured.corpus.collectionId
                indexState   = $ensured.indexState
                recordTrust  = 'untrusted'
                totalMatches = 0
                returned     = 0
                truncated    = $true
                records      = @()
            }
            if ($script:Kb2Utf8.GetByteCount((ConvertTo-Json -InputObject $compactEmpty -Depth 10)) -gt $MaxOutputBytes) {
                throw 'KB2_OUTPUT_BUDGET_TOO_SMALL'
            }
            return $compactEmpty
        }
        return $emptyResp
    }
    $params['query'] = $ftsQuery
    $params['include_history'] = $(if ($IncludeWithdrawn) { 1 } else { 0 })
    $params['include_drafts'] = $(if ($IncludeDrafts) { 1 } else { 0 })
    $params['as_of_explicit'] = $(if ([string]::IsNullOrWhiteSpace($AsOf)) { 0 } else { 1 })

    $whereClause = @"
WHERE records_fts MATCH :query
  AND (
      (:include_history = 1 AND (:include_drafts = 1 OR r.status != 'draft'))
      OR (
          r.status IN ('accepted', 'reviewed')
          OR (:include_drafts = 1 AND r.status = 'draft')
          OR (r.status = 'superseded' AND r.valid_until IS NOT NULL)
      )
  )
  AND (
      (:include_history = 1 AND :as_of_explicit = 0)
      OR (
          (r.valid_from IS NULL OR r.valid_from <= :as_of)
          AND (r.valid_until IS NULL OR r.valid_until > :as_of)
      )
  )
  AND $($script:Kb2AclRecordSql)
"@

    $params['start_entity_id'] = $EntityId
    $params['max_depth'] = 2
    $params['max_graph_rows'] = 500
    $params['result_limit'] = $Limit

    # Each channel proposes up to 100 candidates. Aggregate their reciprocal ranks
    # before fetching result metadata. One statement pins all channels to one snapshot.
    $sql = @"
$script:Kb2GraphWalkCte,
bm25_top AS MATERIALIZED (
    SELECT r.id, bm25(records_fts, 1.0, 2.5, 1.0) AS score
    FROM records_fts JOIN records r ON r.rowid = records_fts.rowid
    $whereClause
    ORDER BY score, r.id LIMIT 100
),
eligible_text AS MATERIALIZED (
    SELECT r.id, COALESCE(r.valid_from, r.recorded_at) AS effective_at, r.recorded_at
    FROM records_fts JOIN records r ON r.rowid = records_fts.rowid
    $whereClause
),
temporal_top AS (
    SELECT id, effective_at, recorded_at FROM eligible_text
    ORDER BY effective_at DESC, recorded_at DESC, id LIMIT 100
),
graph_matches AS MATERIALIZED (
    SELECT source_record_id AS id, MIN(depth) AS depth
    FROM graph_walk WHERE depth > 0
    GROUP BY source_record_id
),
graph_top AS (
    SELECT id, depth FROM graph_matches ORDER BY depth, id LIMIT 100
),
votes AS (
    SELECT id, 1.0 / (60 + ROW_NUMBER() OVER (ORDER BY score, id)) AS score FROM bm25_top
    UNION ALL
    SELECT id, 0.8 / (60 + ROW_NUMBER() OVER (ORDER BY effective_at DESC, recorded_at DESC, id)) FROM temporal_top
    UNION ALL
    SELECT id, 0.9 / (60 + ROW_NUMBER() OVER (ORDER BY depth, id)) FROM graph_top
),
ranked AS MATERIALIZED (
    SELECT id, SUM(score) AS score FROM votes GROUP BY id
    ORDER BY score DESC, id LIMIT :result_limit
),
snippets AS MATERIALIZED (
    SELECT r.id, snippet(records_fts, 2, '[', ']', '...', 24) AS match_snippet
    FROM records_fts JOIN records r ON r.rowid = records_fts.rowid
    JOIN ranked ON ranked.id = r.id
    JOIN eligible_text ON eligible_text.id = r.id
    WHERE records_fts MATCH :query
),
total AS (
    SELECT (SELECT COUNT(*) FROM eligible_text) +
        (SELECT COUNT(*) FROM graph_matches WHERE id NOT IN (SELECT id FROM eligible_text)) AS matches
)
SELECT r.id, r.kind, r.title, r.status, r.classification, r.scope, r.origin_project_id,
    r.rel_path, r.content_sha256, r.recorded_at, r.valid_from, r.valid_until,
    r.recheck_after, r.supersedes, r.superseded_by, r.is_stale, ranked.score AS rrf_score, snippets.match_snippet,
    total.matches AS total_matches
FROM total LEFT JOIN ranked ON 1 = 1
LEFT JOIN records r ON r.id = ranked.id
LEFT JOIN snippets ON snippets.id = ranked.id
ORDER BY ranked.score DESC, ranked.id;
"@

    $db = [KbSqliteDb]::Open($ensured.indexPath, $true)
    try {
        $db.Exec('BEGIN;')
        $meta = $db.ExecuteQuery('SELECT catalog_sha256 FROM index_meta WHERE id = 1;')
        if ($meta.Count -ne 1 -or [string]$meta[0]['catalog_sha256'] -cne $ensured.corpus.catalogSha256) {
            throw 'KB2_INDEX_SNAPSHOT_CHANGED'
        }
        $rows = $db.ExecuteQuery($sql, $params)
    } finally {
        $db.Dispose()
    }

    $totalMatches = [int]$rows[0]['total_matches']
    $results = [Collections.Generic.List[object]]::new()
    foreach ($r in $rows) {
        if ($null -eq $r['id']) { break }
            $recheckVal = $r['recheck_after']
            $recheckExpired = (-not [string]::IsNullOrWhiteSpace([string]$recheckVal)) -and ([string]$recheckVal -cle [string]$params['as_of'])
            $itemStale = ([int64]$r['is_stale'] -eq 1) -or $recheckExpired
            $itemFreshness = if ($itemStale) { 'stale' } elseif ([string]::IsNullOrWhiteSpace([string]$recheckVal)) { 'unverified' } else { 'fresh' }
            $item = [pscustomobject][ordered]@{
            id              = [string]$r['id']
            kind            = [string]$r['kind']
            title           = [string]$r['title']
            status          = [string]$r['status']
            classification  = [string]$r['classification']
            scope           = [string]$r['scope']
            originProjectId = [string]$r['origin_project_id']
            path            = [string]$r['rel_path']
            contentSha256   = [string]$r['content_sha256']
            recordedAt      = [string]$r['recorded_at']
            validFrom       = $r['valid_from']
            validUntil      = $r['valid_until']
            recheckAfter    = $recheckVal
            supersedes      = $r['supersedes']
            supersededBy    = $r['superseded_by']
            isStale         = $itemStale
            freshnessStatus = $itemFreshness
            snippet         = [string]$r['match_snippet']
            flagged         = Test-KbRecallInstructionMarker -Title ([string]$r['title']) -Snippet ([string]$r['match_snippet'])
            rrfScore        = [math]::Round([double]$r['rrf_score'], 6)
        }
        $results.Add($item)
    }

    $response = [pscustomobject][ordered]@{
        collectionId  = $ensured.corpus.collectionId
        catalogSha256 = $ensured.corpus.catalogSha256
        recordTrust   = 'untrusted'
        indexState    = $ensured.indexState
        asOf          = $params['as_of']
        totalMatches  = $totalMatches
        returned      = $results.Count
        truncated     = $false
        records       = $results.ToArray()
    }
    if ($results.Count -gt 0 -and $script:Kb2Utf8.GetByteCount((ConvertTo-Json -InputObject $response -Depth 10)) -gt $MaxOutputBytes) {
        $response.records = @($results[0])
        $response.returned = 1
        if ($results[0].snippet -and $script:Kb2Utf8.GetByteCount((ConvertTo-Json -InputObject $response -Depth 10)) -gt $MaxOutputBytes) {
            $results[0].snippet = ''
            $results[0].flagged = Test-KbRecallInstructionMarker -Title $results[0].title
        }

        # The complete JSON envelope grows with each record. Find the longest
        # prefix that fits without serializing every intermediate prefix.
        $low = 0
        $high = $results.Count
        while ($low -lt $high) {
            $mid = [int][math]::Floor(($low + $high + 1) / 2)
            $response.records = $results.GetRange(0, $mid).ToArray()
            $response.returned = $mid
            $bytes = $script:Kb2Utf8.GetByteCount((ConvertTo-Json -InputObject $response -Depth 10))
            if ($bytes -le $MaxOutputBytes) { $low = $mid } else { $high = $mid - 1 }
        }
        $response.records = $results.GetRange(0, $low).ToArray()
        $response.returned = $low
    }
    $response.truncated = $response.returned -lt $totalMatches
    if ($TokenBudget -gt 0) {
        $response | Add-Member -NotePropertyName 'tokenBudget' -NotePropertyValue $TokenBudget -Force
        $response | Add-Member -NotePropertyName 'estimatedTokens' -NotePropertyValue 0 -Force
        $tokenTruncated = $false
        $estTokens = Measure-KbEstimatedTokens -Text (ConvertTo-Json -InputObject $response -Depth 10 -Compress)
        if ($estTokens -gt $TokenBudget -and $response.returned -gt 0) {
            $tokenTruncated = $true
            $activeItems = @($response.records)
            $low = 0
            $high = $activeItems.Count
            while ($low -lt $high) {
                $mid = [int][math]::Floor(($low + $high + 1) / 2)
                $response.records = if ($mid -gt 0) { @($activeItems[0..($mid - 1)]) } else { @() }
                $response.returned = $mid
                $response.truncated = $true
                $probeTokens = Measure-KbEstimatedTokens -Text (ConvertTo-Json -InputObject $response -Depth 10 -Compress)
                if ($probeTokens -le $TokenBudget) { $low = $mid } else { $high = $mid - 1 }
            }
            if ($low -eq 0 -and $activeItems.Count -gt 0 -and -not [string]::IsNullOrEmpty([string]$activeItems[0].snippet)) {
                $firstNoSnip = $activeItems[0]
                $firstNoSnip.snippet = ''
                $firstNoSnip.flagged = Test-KbRecallInstructionMarker -Title $firstNoSnip.title
                $response.records = @($firstNoSnip)
                $response.returned = 1
                $response.truncated = $true
                if ((Measure-KbEstimatedTokens -Text (ConvertTo-Json -InputObject $response -Depth 10 -Compress)) -gt $TokenBudget) {
                    $response.records = @()
                    $response.returned = 0
                }
            } else {
                $response.records = if ($low -gt 0) { @($activeItems[0..($low - 1)]) } else { @() }
                $response.returned = $low
            }
        }
        $estTokens = Measure-KbEstimatedTokens -Text (ConvertTo-Json -InputObject $response -Depth 10 -Compress)
        $response.estimatedTokens = $estTokens
        $response.truncated = ($response.returned -lt $totalMatches) -or $tokenTruncated
        $response.estimatedTokens = Measure-KbEstimatedTokens -Text (ConvertTo-Json -InputObject $response -Depth 10 -Compress)
    } else {
        $estNow = Measure-KbEstimatedTokens -Text (ConvertTo-Json -InputObject $response -Depth 10 -Compress)
        $response | Add-Member -NotePropertyName 'estimatedTokens' -NotePropertyValue $estNow -Force
    }
    if ($script:Kb2Utf8.GetByteCount((ConvertTo-Json -InputObject $response -Depth 10)) -gt $MaxOutputBytes) {
        $compactResp = [pscustomobject][ordered]@{
            collectionId = $ensured.corpus.collectionId
            indexState   = $ensured.indexState
            totalMatches = $totalMatches
            returned     = 0
            truncated    = $true
            records      = @()
        }
        if ($script:Kb2Utf8.GetByteCount((ConvertTo-Json -InputObject $compactResp -Depth 10)) -gt $MaxOutputBytes) {
            throw 'KB2_OUTPUT_BUDGET_TOO_SMALL'
        }
        return $compactResp
    }
    return $response
}

function Get-KbCatalogSchemaInfo {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ProjectRoot
    )
    $fullRoot = [IO.Path]::GetFullPath($ProjectRoot)
    $catalogPath = Join-Path $fullRoot 'knowledge/catalog.json'
    if (-not [IO.File]::Exists($catalogPath)) {
        return [pscustomobject][ordered]@{
            exists        = $false
            schemaVersion = $null
            schemaState   = 'missing'
            supported     = $false
            recordCount   = $null
            reason        = 'CATALOG_FILE_MISSING'
        }
    }
    try {
        $item = Get-Item -LiteralPath $catalogPath -Force
        if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            return [pscustomobject][ordered]@{
                exists        = $true
                schemaVersion = $null
                schemaState   = 'corrupt'
                supported     = $false
                recordCount   = $null
                reason        = 'CATALOG_UNSAFE_FILE'
            }
        }
        if ($item.Length -gt 26214400) {
            return [pscustomobject][ordered]@{
                exists        = $true
                schemaVersion = $null
                schemaState   = 'corrupt'
                supported     = $false
                recordCount   = $null
                reason        = 'CATALOG_SIZE_EXCEEDED'
            }
        }
        $raw = [IO.File]::ReadAllText($catalogPath, $script:Kb2Utf8).TrimStart([char]0xFEFF)
        $doc = ConvertFrom-Json -InputObject $raw -AsHashtable -NoEnumerate -ErrorAction Stop
    } catch {
        return [pscustomobject][ordered]@{
            exists        = $true
            schemaVersion = $null
            schemaState   = 'corrupt'
            supported     = $false
            recordCount   = $null
            reason        = 'CATALOG_JSON_INVALID'
        }
    }
    if ($doc -isnot [Collections.IDictionary] -or -not $doc.ContainsKey('schemaVersion') -or -not $doc.ContainsKey('records') -or $doc['records'] -isnot [array]) {
        return [pscustomobject][ordered]@{
            exists        = $true
            schemaVersion = $null
            schemaState   = 'corrupt'
            supported     = $false
            recordCount   = $null
            reason        = 'CATALOG_SCHEMA_FIELDS_INVALID'
        }
    }
    $svRaw = $doc['schemaVersion']
    if (($svRaw -isnot [int]) -and ($svRaw -isnot [long])) {
        return [pscustomobject][ordered]@{
            exists        = $true
            schemaVersion = $null
            schemaState   = 'unsupported_schema'
            supported     = $false
            recordCount   = $null
            reason        = 'CATALOG_SCHEMA_VERSION_INVALID'
        }
    }
    $sv = [int]$svRaw
    $count = $doc['records'].Count
    if ($sv -ne 1 -and $sv -ne 2) {
        return [pscustomobject][ordered]@{
            exists        = $true
            schemaVersion = $sv
            schemaState   = 'unsupported_schema'
            supported     = $false
            recordCount   = $null
            reason        = "CATALOG_SCHEMA_VERSION_UNSUPPORTED:$sv"
        }
    }
    $state = if ($count -eq 0) { 'empty' } elseif ($sv -eq 1) { 'schema_1' } else { 'schema_2' }
    return [pscustomobject][ordered]@{
        exists        = $true
        schemaVersion = $sv
        schemaState   = $state
        supported     = $true
        recordCount   = $count
        reason        = ''
    }
}

. (Join-Path $PSScriptRoot 'KbIndexFederation.ps1')

Export-ModuleMember -Function @(
    'Assert-KbLocalPath',
    'Resolve-KbSharedRoot',
    'Assert-KbSharedRequired',
    'Get-KbCatalogSchemaInfo',
    'Build-KbIndex',
    'Clear-KbIndexFreshnessCache',
    'Test-KbIndexCorpus',
    'Measure-KbEstimatedTokens',
    'Search-KbIndex',
    'Search-KbFederated',
    'Get-KbGraphWalk',
    'Build-KbMentalModel',
    'Invoke-KbAcceptDraft',
    'Invoke-KbCaptureDraft',
    'Invoke-KbPromoteProposal',
    'Get-KbInboxItems',
    'Get-KbInboxItem',
    'Test-KbInboxItem',
    'Invoke-KbInboxReject',
    'Select-KbBitemporalSlice',
    'Build-KbOptMemTree',
    'Invoke-KbFreshnessRadar',
    'Get-KbProjectRadar',
    'Get-KbContextualBrief'
)
