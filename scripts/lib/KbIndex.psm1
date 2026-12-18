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

function Test-KbIndexCorpus {
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$ProjectRoot, [byte[]]$CatalogBytes)

    $corpus = Read-KbCatalogNormalized -Root $ProjectRoot -CatalogBytes $CatalogBytes
    $paths = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    $recordsDir = Assert-KbLocalPath -Path (Join-Path $corpus.projectRoot 'knowledge/records') -MustExist $true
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

    $lockPath = Assert-KbLocalPath -Path "$TargetPath.lock" -MustExist $false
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
    $targetPath = Assert-KbLocalPath -Path $IndexPath -MustExist $false
    $parentDir = Split-Path -Parent $targetPath
    $null = Assert-KbLocalPath -Path $parentDir -MustExist $false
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
    $fullRoot = Assert-KbLocalPath -Path $ProjectRoot -MustExist $true
    $catalogPath = Resolve-KbRelFile -Root $fullRoot -RelativePath 'knowledge/catalog.json'
    $effectiveIndexPath = if ([string]::IsNullOrWhiteSpace($IndexPath)) { Join-Path $fullRoot '.index/kb.sqlite' } else { $IndexPath }
    $targetPath = Assert-KbLocalPath -Path $effectiveIndexPath -MustExist $false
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
        [bool]$AllowRestricted,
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
    $params = Get-CallerSqlParams -Corpus $ensured.corpus -CallerProjectId $CallerProjectId -CallerRole $CallerRole -AllowRestricted ([bool]$AllowRestricted) -AsOf $AsOf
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
        [string]$IndexPath
    )

    $ftsQuery = Format-FtsMatchExpression -Query $Query
    $ensured = Ensure-FreshKbIndex -ProjectRoot $ProjectRoot -IndexPath $IndexPath
    $params = Get-CallerSqlParams -Corpus $ensured.corpus -CallerProjectId $CallerProjectId -CallerRole $CallerRole -AllowRestricted ([bool]$AllowRestricted) -AsOf $AsOf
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
    $params = Get-CallerSqlParams -Corpus $ensured.corpus -CallerProjectId $CallerProjectId -CallerRole $CallerRole -AllowRestricted ([bool]$AllowRestricted) -AsOf $AsOf

    $recSql = @"
SELECT r.id, r.kind, r.title, r.content_sha256, r.recorded_at
FROM records r
WHERE r.kind IN ('decision', 'observation', 'fact')
  AND r.status IN ('accepted', 'reviewed')
  AND (r.valid_from IS NULL OR r.valid_from <= :as_of)
  AND (r.valid_until IS NULL OR r.valid_until > :as_of)
  AND $($script:Kb2AclRecordSql)
ORDER BY r.recorded_at DESC, r.id ASC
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

    if (Test-KbCronContext -RetainCron ([bool]$RetainCron) -CallerRole $CallerRole) { throw 'KB_RETAIN_CRON_FORBIDDEN' }

    if ($DraftId -cnotmatch '\A[a-zA-Z0-9-]{3,64}\z') { throw 'KB2_INVALID_DRAFT_ID' }
    if ($RecordId -cnotmatch '\A[a-z][a-z0-9-]{2,63}\z') { throw 'KB2_RECORD_ID' }

    $fullRoot = Assert-KbLocalPath -Path $ProjectRoot -MustExist $true
    $dataKbDir = Assert-KbLocalPath -Path (Join-Path $fullRoot 'data/knowledge') -MustExist $false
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
        $absRecordPath = Assert-KbLocalPath -Path (Join-Path $fullRoot $relRecordPath) -MustExist $false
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

        $catalogJson = (($doc | ConvertTo-Json -Depth 16) -replace "`r`n", "`n").TrimEnd() + "`n"
        $tmpCatalogPath = "$catalogPath.tmp." + [guid]::NewGuid().ToString('N')
        $createdRecordFile = $false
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

    if (Test-KbCronContext -RetainCron ([bool]$RetainCron) -CallerRole $CallerRole -Runtime $Runtime) {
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

    $inboxDir = Assert-KbLocalPath -Path (Join-Path $corpus.projectRoot 'data/knowledge/inbox') -MustExist $false
    if (-not [IO.Directory]::Exists($inboxDir)) {
        [void][IO.Directory]::CreateDirectory($inboxDir)
    }
    $null = Assert-KbLocalPath -Path $inboxDir -MustExist $true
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
        param([string]$Candidate)
        try {
            $full = Assert-KbLocalPath -Path $Candidate -MustExist $true
            if (-not [IO.Directory]::Exists($full)) { throw 'KB_SHARED_UNAVAILABLE' }
            $null = Resolve-KbRelFile -Root $full -RelativePath 'knowledge/catalog.json'
            return $full
        } catch {
            throw 'KB_SHARED_UNAVAILABLE'
        }
    }

    $envPath = [Environment]::GetEnvironmentVariable('ETALON_KNOWLEDGE_BASE')
    if (-not [string]::IsNullOrWhiteSpace($envPath)) {
        return (& $validateShared $envPath)
    }

    $fullProj = Assert-KbLocalPath -Path $ProjectRoot -MustExist $true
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
        $safeMarker = Assert-KbLocalPath -Path $markerPath -MustExist $true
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
        [string]$IndexPath
    )

    $fullLocalRoot = Assert-KbLocalPath -Path $ProjectRoot -MustExist $true
    $localArgs = @{
        ProjectRoot    = $fullLocalRoot
        Query          = $Query
        CallerRole     = $CallerRole
        Limit          = $Limit
        MaxOutputBytes = $MaxOutputBytes
    }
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
                $resolvedShared = Assert-KbLocalPath -Path $SharedRoot -MustExist $true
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
            $sharedIndexDir = if ($IndexPath) { Split-Path -Parent (Assert-KbLocalPath -Path $IndexPath -MustExist $false) } else { Join-Path $fullLocalRoot '.index' }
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
    if ($script:Kb2Utf8.GetByteCount((ConvertTo-Json -InputObject $fedResp -Depth 10)) -gt $MaxOutputBytes) {
        $fedResp.sharedRoot = $null
        if ($fedResp.query.Length -gt 64) { $fedResp.query = $fedResp.query.Substring(0, 64) }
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

    if (Test-KbCronContext -RetainCron ([bool]$RetainCron) -CallerRole $CallerRole) { throw 'KB_RETAIN_CRON_FORBIDDEN' }

    $fullLocalRoot = Assert-KbLocalPath -Path $ProjectRoot -MustExist $true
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
    if (Get-Command -Name 'Test-KbSanitizedRecord' -ErrorAction SilentlyContinue) {
        $sanCheck = Test-KbSanitizedRecord -Content ($record.title + "`n" + $record.bodyMarkdown) -OriginCommitSha ''
        $sanBlocking = @($sanCheck.findings | Where-Object { $_ -cne 'MISSING_OR_INVALID_ORIGIN_COMMIT_SHA' })
        if ($sanBlocking.Count -gt 0) {
            throw ('KB_PROMOTE_SANITIZER_BLOCKED:' + ($sanBlocking -join ','))
        }
    }

    $resolvedShared = $null
    if (-not [string]::IsNullOrWhiteSpace($SharedRoot)) {
        try {
            $resolvedShared = Assert-KbLocalPath -Path $SharedRoot -MustExist $true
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

    $inboxDir = Assert-KbLocalPath -Path (Join-Path $resolvedShared 'data/knowledge/inbox') -MustExist $false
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
    $ready = Assert-KbLocalPath -Path (Join-Path $inboxDir "$proposalId.json") -MustExist $false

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
        $null = Assert-KbLocalPath -Path $inboxDir -MustExist $true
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

function Assert-KbInboxDraftId {
    param([Parameter(Mandatory)][string]$DraftId)
    if ([string]::IsNullOrWhiteSpace($DraftId) -or $DraftId -cnotmatch '\A[a-zA-Z0-9][a-zA-Z0-9_-]{2,63}\z') {
        throw 'KB2_INBOX_INVALID_ID'
    }
}

function Get-KbInboxItems {
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$ProjectRoot)

    $fullRoot = Assert-KbLocalPath -Path $ProjectRoot -MustExist $true
    $inboxPath = Join-Path $fullRoot 'data/knowledge/inbox'
    $inboxDir = Assert-KbLocalPath -Path $inboxPath -MustExist $false
    if (-not [IO.Directory]::Exists($inboxDir)) {
        return [pscustomobject][ordered]@{
            status              = 'ok'
            count               = 0
            incompletePartCount = 0
            incompleteParts     = @()
            rejectedCount       = 0
            items               = @()
        }
    }

    $items = [Collections.Generic.List[object]]::new()
    $jsonFiles = @(Get-ChildItem -LiteralPath $inboxDir -Filter '*.json' -File -Force | Sort-Object Name)
    foreach ($jf in $jsonFiles) {
        if (($jf.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'KB2_REPARSE_POINT' }
        $draftId = [IO.Path]::GetFileNameWithoutExtension($jf.Name)
        $rawBytes = [IO.File]::ReadAllBytes($jf.FullName)
        $sha = Get-BytesSha256 $rawBytes
        try {
            $parsed = $script:Kb2Utf8.GetString($rawBytes).TrimStart([char]0xFEFF) | ConvertFrom-Json -AsHashtable -DateKind String
            if ($parsed -isnot [Collections.IDictionary]) { throw 'KB2_INBOX_JSON_INVALID' }
            $items.Add([pscustomobject][ordered]@{
                draftId   = $draftId
                file      = "data/knowledge/inbox/$($jf.Name)"
                title     = if ($parsed.Contains('title')) { [string]$parsed['title'] } else { $null }
                scope     = if ($parsed.Contains('scope')) { [string]$parsed['scope'] } else { $null }
                author    = if ($parsed.Contains('author')) { [string]$parsed['author'] } else { $null }
                createdAt = if ($parsed.Contains('createdAt')) { [string]$parsed['createdAt'] } else { $null }
                bytes     = $rawBytes.LongLength
                sha256    = $sha
                valid     = $true
            })
        } catch {
            $items.Add([pscustomobject][ordered]@{
                draftId = $draftId
                file    = "data/knowledge/inbox/$($jf.Name)"
                bytes   = $rawBytes.LongLength
                sha256  = $sha
                valid   = $false
                error   = 'KB2_INBOX_JSON_INVALID'
            })
        }
    }

    $parts = [Collections.Generic.List[object]]::new()
    $partFiles = @(Get-ChildItem -LiteralPath $inboxDir -Filter '*.part' -File -Force | Sort-Object Name)
    foreach ($pf in $partFiles) {
        if (($pf.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'KB2_REPARSE_POINT' }
        $parts.Add([pscustomobject][ordered]@{
            file         = "data/knowledge/inbox/$($pf.Name)"
            bytes        = $pf.Length
            lastWriteUtc = $pf.LastWriteTimeUtc.ToString('o')
            diagnostic   = 'INCOMPLETE_CAPTURE_PART'
        })
    }

    $rejectedCount = 0
    $rejectedDir = Join-Path $inboxDir 'rejected'
    if ([IO.Directory]::Exists($rejectedDir)) {
        $null = Assert-KbLocalPath -Path $rejectedDir -MustExist $true
        $rejectedCount = @(
            Get-ChildItem -LiteralPath $rejectedDir -Filter '*.json' -File -Force |
                Where-Object { -not $_.Name.EndsWith('.rejected.json', [StringComparison]::OrdinalIgnoreCase) }
        ).Count
    }

    return [pscustomobject][ordered]@{
        status              = 'ok'
        count               = $items.Count
        incompletePartCount = $parts.Count
        incompleteParts     = @($parts)
        rejectedCount       = $rejectedCount
        items               = @($items)
    }
}

function Get-KbInboxItem {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ProjectRoot,
        [Parameter(Mandatory)][string]$DraftId
    )

    Assert-KbInboxDraftId -DraftId $DraftId
    $fullRoot = Assert-KbLocalPath -Path $ProjectRoot -MustExist $true
    $relFile = "data/knowledge/inbox/$DraftId.json"
    $abs = Resolve-KbRelFile -Root $fullRoot -RelativePath $relFile
    $bytes = [IO.File]::ReadAllBytes($abs)
    if ($bytes.LongLength -gt 131072) { throw 'KB2_CAPTURE_TOO_LARGE' }
    try {
        $doc = $script:Kb2Utf8.GetString($bytes).TrimStart([char]0xFEFF) | ConvertFrom-Json -AsHashtable -DateKind String
    } catch {
        throw 'KB2_INBOX_JSON_INVALID'
    }
    if ($doc -isnot [Collections.IDictionary]) { throw 'KB2_INBOX_JSON_INVALID' }
    return [pscustomobject][ordered]@{
        draftId  = $DraftId
        file     = $relFile
        bytes    = $bytes.LongLength
        sha256   = (Get-BytesSha256 $bytes)
        proposal = $doc
    }
}

function Test-KbInboxItem {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ProjectRoot,
        [Parameter(Mandatory)][string]$DraftId
    )

    Assert-KbInboxDraftId -DraftId $DraftId
    $fullRoot = Assert-KbLocalPath -Path $ProjectRoot -MustExist $true
    $corpus = Read-KbCatalogNormalized -Root $fullRoot
    $errors = [Collections.Generic.List[string]]::new()
    $sha = $null

    $item = $null
    try {
        $item = Get-KbInboxItem -ProjectRoot $fullRoot -DraftId $DraftId
        $sha = $item.sha256
    } catch {
        $errors.Add($_.Exception.Message)
    }

    if ($null -ne $item) {
        $doc = $item.proposal
        $isPromotion = $doc.Contains('kind') -and ([string]$doc['kind'] -ceq 'promotion-proposal')
        if ($isPromotion) {
            foreach ($req in @('id', 'kind', 'status', 'sourceProjectId', 'sourceRecordId', 'sourceContentSha256', 'title', 'text', 'author', 'createdAt')) {
                if (-not $doc.Contains($req) -or $doc[$req] -isnot [string] -or [string]::IsNullOrWhiteSpace([string]$doc[$req])) {
                    $errors.Add("MISSING_OR_INVALID_FIELD:$req")
                }
            }
            if ($doc.Contains('status') -and [string]$doc['status'] -cne 'draft') {
                $errors.Add('INVALID_STATUS')
            }
            if ($doc.Contains('sourceContentSha256') -and ([string]$doc['sourceContentSha256'] -cnotmatch '\A[0-9a-f]{64}\z')) {
                $errors.Add('INVALID_SOURCE_SHA256')
            }
            if (-not $doc.Contains('audience') -or $null -eq $doc['audience'] -or @($doc['audience']).Count -eq 0) {
                $errors.Add('MISSING_OR_INVALID_FIELD:audience')
            }
            if (-not $doc.Contains('provenance') -or $doc['provenance'] -isnot [Collections.IDictionary]) {
                $errors.Add('MISSING_OR_INVALID_FIELD:provenance')
            }
        } else {
            foreach ($req in @('id', 'projectId', 'createdAt', 'status', 'title', 'text', 'source', 'scope', 'author', 'runtime')) {
                if (-not $doc.Contains($req) -or $doc[$req] -isnot [string] -or [string]::IsNullOrWhiteSpace([string]$doc[$req])) {
                    $errors.Add("MISSING_OR_INVALID_FIELD:$req")
                }
            }
            if ($doc.Contains('status') -and [string]$doc['status'] -cne 'draft') {
                $errors.Add('INVALID_STATUS')
            }
            if ($doc.Contains('projectId') -and [string]$doc['projectId'] -cne $corpus.projectId) {
                $errors.Add('PROJECT_ID_MISMATCH')
            }
        }
        $secretParts = [Collections.Generic.List[string]]::new()
        foreach ($key in $doc.Keys) {
            if ($doc[$key] -is [string]) { $secretParts.Add([string]$doc[$key]) }
        }
        try {
            Assert-KbNoSecret ($secretParts -join "`n")
        } catch {
            $errors.Add($_.Exception.Message)
        }
    }

    return [pscustomobject][ordered]@{
        draftId = $DraftId
        valid   = ($errors.Count -eq 0)
        errors  = @($errors)
        sha256  = $sha
    }
}

function Invoke-KbInboxReject {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ProjectRoot,
        [Parameter(Mandatory)][string]$DraftId,
        [Parameter(Mandatory)][string]$Reason
    )

    Assert-KbInboxDraftId -DraftId $DraftId
    if ([string]::IsNullOrWhiteSpace($Reason) -or $Reason.Length -gt 500) {
        throw 'KB2_STRING_INVALID'
    }
    Assert-KbNoSecret $Reason

    $fullRoot = Assert-KbLocalPath -Path $ProjectRoot -MustExist $true
    $relFile = "data/knowledge/inbox/$DraftId.json"
    $srcPath = Resolve-KbRelFile -Root $fullRoot -RelativePath $relFile
    $srcBytes = [IO.File]::ReadAllBytes($srcPath)
    $srcSha = Get-BytesSha256 $srcBytes

    $rejectedDirPath = Join-Path $fullRoot 'data/knowledge/inbox/rejected'
    $rejectedDir = Assert-KbLocalPath -Path $rejectedDirPath -MustExist $false
    if (-not [IO.Directory]::Exists($rejectedDir)) {
        [void][IO.Directory]::CreateDirectory($rejectedDir)
    }
    $null = Assert-KbLocalPath -Path $rejectedDir -MustExist $true

    $destJson = Join-Path $rejectedDir "$DraftId.json"
    $destAudit = Join-Path $rejectedDir "$DraftId.rejected.json"
    if ([IO.File]::Exists($destJson)) { throw 'KB2_INBOX_REJECT_EXISTS' }

    $auditObj = [ordered]@{
        schemaVersion = 1
        draftId       = $DraftId
        rejectedAtUtc = [DateTimeOffset]::UtcNow.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'", [Globalization.CultureInfo]::InvariantCulture)
        reason        = $Reason.Trim()
        sourceSha256  = $srcSha
    }
    $auditText = (($auditObj | ConvertTo-Json -Depth 6) -replace "`r`n", "`n").TrimEnd() + "`n"
    [IO.File]::WriteAllBytes($destAudit, $script:Kb2Utf8.GetBytes($auditText))
    [IO.File]::Move($srcPath, $destJson, $false)

    return [pscustomobject][ordered]@{
        status       = 'rejected'
        draftId      = $DraftId
        reason       = $Reason.Trim()
        sourceSha256 = $srcSha
        archivedFile = "data/knowledge/inbox/rejected/$DraftId.json"
        auditFile    = "data/knowledge/inbox/rejected/$DraftId.rejected.json"
    }
}

function Get-KbSafeProp {
    param([Parameter(Mandatory)][object]$Obj, [Parameter(Mandatory)][string]$Name, $Default = '')
    if ($Obj -is [System.Collections.IDictionary]) {
        if ($Obj.Contains($Name)) { return $Obj[$Name] }
        return $Default
    }
    $prop = $Obj.PSObject.Properties[$Name]
    if ($null -ne $prop) { return $prop.Value }
    return $Default
}

function Select-KbBitemporalSlice {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][AllowEmptyCollection()][object[]]$Edges,
        [Parameter(Mandatory)][string]$AsOfValidUtc,
        [Parameter(Mandatory)][string]$AsOfTxUtc
    )

    $validAt = [DateTimeOffset]::Parse($AsOfValidUtc, [Globalization.CultureInfo]::InvariantCulture)
    $txAt = [DateTimeOffset]::Parse($AsOfTxUtc, [Globalization.CultureInfo]::InvariantCulture)

    $matched = [System.Collections.Generic.List[object]]::new()
    foreach ($edge in $Edges) {
        if ($null -eq $edge) { continue }
        $vFromRaw = [string](Get-KbSafeProp -Obj $edge -Name 'valid_from' -Default '')
        $tFromRaw = [string](Get-KbSafeProp -Obj $edge -Name 'tx_from' -Default '')
        if ([string]::IsNullOrWhiteSpace($vFromRaw) -or [string]::IsNullOrWhiteSpace($tFromRaw)) { continue }
        $vFrom = [DateTimeOffset]::Parse($vFromRaw, [Globalization.CultureInfo]::InvariantCulture)
        $tFrom = [DateTimeOffset]::Parse($tFromRaw, [Globalization.CultureInfo]::InvariantCulture)
        $vToRaw = [string](Get-KbSafeProp -Obj $edge -Name 'valid_to' -Default '')
        $tToRaw = [string](Get-KbSafeProp -Obj $edge -Name 'tx_to' -Default '')
        $vToOk = if ([string]::IsNullOrWhiteSpace($vToRaw)) { $true } else { $validAt -lt [DateTimeOffset]::Parse($vToRaw, [Globalization.CultureInfo]::InvariantCulture) }
        $tToOk = if ([string]::IsNullOrWhiteSpace($tToRaw)) { $true } else { $txAt -lt [DateTimeOffset]::Parse($tToRaw, [Globalization.CultureInfo]::InvariantCulture) }
        if ($validAt -ge $vFrom -and $vToOk -and $txAt -ge $tFrom -and $tToOk) {
            $matched.Add($edge)
        }
    }
    return @($matched)
}

function Build-KbOptMemTree {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][AllowEmptyCollection()][object[]]$Records
    )

    $tree = [ordered]@{}
    foreach ($rec in $Records) {
        if ($null -eq $rec) { continue }
        $domVal = [string](Get-KbSafeProp -Obj $rec -Name 'domain' -Default '')
        $dom = if ([string]::IsNullOrWhiteSpace($domVal)) { 'general' } else { $domVal }
        if (-not $tree.Contains($dom)) {
            $tree[$dom] = [System.Collections.Generic.List[object]]::new()
        }
        $tree[$dom].Add([pscustomobject][ordered]@{
            id      = [string](Get-KbSafeProp -Obj $rec -Name 'id' -Default '')
            title   = [string](Get-KbSafeProp -Obj $rec -Name 'title' -Default '')
            status  = [string](Get-KbSafeProp -Obj $rec -Name 'status' -Default '')
            summary = [string](Get-KbSafeProp -Obj $rec -Name 'summary' -Default '')
        })
    }
    return [pscustomobject][ordered]@{
        schemaVersion = 1
        format        = 'OPTMEM_TREE_V1'
        domainsCount  = $tree.Count
        domains       = $tree
    }
}

function Invoke-KbFreshnessRadar {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][AllowEmptyCollection()][object[]]$Records,
        [Parameter(Mandatory)][hashtable]$CurrentLockHashes,
        [hashtable]$CurrentSourceHashes = @{},
        [string]$NowUtc = ([DateTimeOffset]::UtcNow.ToString('o', [Globalization.CultureInfo]::InvariantCulture))
    )

    $nowDto = [DateTimeOffset]::Parse($NowUtc, [Globalization.CultureInfo]::InvariantCulture).ToUniversalTime()
    $results = [System.Collections.Generic.List[object]]::new()
    $staleCount = 0

    foreach ($rec in $Records) {
        if ($null -eq $rec) { continue }
        $reasons = [System.Collections.Generic.List[string]]::new()
        $recId = [string](Get-KbSafeProp -Obj $rec -Name 'id' -Default '')
        $recheckRaw = [string](Get-KbSafeProp -Obj $rec -Name 'recheckAfter' -Default '')
        if ([string]::IsNullOrWhiteSpace($recheckRaw)) {
            $recheckRaw = [string](Get-KbSafeProp -Obj $rec -Name 'recheck_after' -Default '')
        }
        $staleAfter = [string](Get-KbSafeProp -Obj $rec -Name 'stale_after' -Default '')
        $expiryRaw = if (-not [string]::IsNullOrWhiteSpace($recheckRaw)) { $recheckRaw } else { $staleAfter }
        $hasExpiryCheck = -not [string]::IsNullOrWhiteSpace($expiryRaw)
        if ($hasExpiryCheck) {
            $exp = [DateTimeOffset]::Parse($expiryRaw, [Globalization.CultureInfo]::InvariantCulture).ToUniversalTime()
            if ($nowDto -ge $exp) {
                $reasons.Add('STALE_AFTER_EXPIRED')
            }
        }
        $lockKey = [string](Get-KbSafeProp -Obj $rec -Name 'lockfileKey' -Default '')
        $lockHash = [string](Get-KbSafeProp -Obj $rec -Name 'lockfileSha256' -Default '')
        $hasLockCheck = -not [string]::IsNullOrWhiteSpace($lockKey)
        if ($hasLockCheck) {
            if (-not $CurrentLockHashes.ContainsKey($lockKey) -or [string]$CurrentLockHashes[$lockKey] -cne $lockHash) {
                $reasons.Add('LOCKFILE_DRIFT_DETECTED')
            }
        }
        $srcHash = [string](Get-KbSafeProp -Obj $rec -Name 'sourceSha256' -Default '')
        $hasSourceCheck = (-not [string]::IsNullOrWhiteSpace($srcHash)) -and $CurrentSourceHashes.ContainsKey($recId)
        if ($hasSourceCheck) {
            if ([string]$CurrentSourceHashes[$recId] -cne $srcHash) {
                $reasons.Add('SOURCE_HASH_DRIFT_DETECTED')
            }
        }

        $isStale = ($reasons.Count -gt 0)
        if ($isStale) { $staleCount++ }
        $freshLabel = if ($isStale) {
            'STALE_REVIEW_REQUIRED'
        } elseif (-not $hasExpiryCheck -and -not $hasLockCheck -and -not $hasSourceCheck) {
            'UNVERIFIED'
        } else {
            'FRESH'
        }
        $results.Add([pscustomobject][ordered]@{
            id              = $recId
            freshnessStatus = $freshLabel
            reasons         = @($reasons)
        })
    }

    return [pscustomobject][ordered]@{
        checkedAtUtc = $nowDto.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'", [Globalization.CultureInfo]::InvariantCulture)
        totalRecords = $results.Count
        staleCount   = $staleCount
        records      = @($results)
    }
}

Export-ModuleMember -Function @(
    'Assert-KbLocalPath',
    'Resolve-KbSharedRoot',
    'Build-KbIndex',
    'Clear-KbIndexFreshnessCache',
    'Test-KbIndexCorpus',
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
    'Invoke-KbFreshnessRadar'
)
