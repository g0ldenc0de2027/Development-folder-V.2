#Requires -Version 7.6

<#
.SYNOPSIS
Read or validate a local Markdown knowledge collection, or capture a draft proposal.

.DESCRIPTION
Check verifies catalogue and pinned rules integrity. Doctor checks shared-collection discovery and directory availability.
Search is literal and reports the total, returned count and truncation. No matches returns an empty records array.
Get reads one record by ID. Context returns pinned rules and the selected records within its limits.
Capture requires Title, Text, Source, Scope, Author and Runtime and writes a draft proposal to the local inbox.

.PARAMETER Command
check (default), search, get, context, capture or doctor.

.PARAMETER ProjectRoot
Collection root. Defaults to the project containing this script.

.PARAMETER Id
Record ID required by get and optional for context.

.PARAMETER Query
Literal case-insensitive search text required by search.

.PARAMETER Limit
Maximum records selected, from 1 through 1000. Defaults to 100.

.PARAMETER ExpectedCollectionId
Expected collection UUID in D format for check, search, get or context. A mismatch stops the command before record bodies are read.

.PARAMETER Compact
Return search metadata without record bodies. Applies to search only.

.PARAMETER MaxBytes
Context UTF-8 response budget including the final LF. Defaults to 131072 bytes. Range 512 through 262144.

.PARAMETER MaxOutputBytes
Search and get UTF-8 response budget including the final LF. Defaults to 131072 bytes. Range 512 through 2097152.

.PARAMETER IncludeWithdrawn
Enable historical search or get, including withdrawn and superseded records. Context refuses this switch.

.PARAMETER IncludeDraft
Include unreviewed draft records in search, get, or context output with an explicit draft warning.

.PARAMETER Title
Title of the draft proposal. Required by capture.

.PARAMETER Text
Text of the draft proposal. Required by capture.

.PARAMETER Source
Provenance of the information recorded in the draft. Required by capture.

.PARAMETER Scope
Scope to which the draft proposal applies. Required by capture.

.PARAMETER Author
Declared author of the draft proposal. Required by capture.

.PARAMETER Runtime
Runtime or model identifier associated with the draft. Required by capture.

.EXAMPLE
pwsh -NoProfile -File scripts/kb.ps1 search -Query 'backup' -Compact -Limit 20

.EXAMPLE
pwsh -NoProfile -File scripts/kb.ps1 context -Id local-first -MaxBytes 131072
#>
[CmdletBinding()]
param(
    [ValidateSet('check','search','get','context','capture','doctor')][string]$Command = 'check',
    [string]$ProjectRoot = (Join-Path $PSScriptRoot '..'),
    [string]$Id, [string]$Query, [string]$Title, [string]$Text,
    [string]$Source, [string]$Scope, [string]$Author, [string]$Runtime,
    [ValidateRange(1,1000)][int]$Limit = 100,
    [ValidateRange(0,100000)][int]$Offset = 0,
    [string[]]$Ids = @(),
    [ValidateRange(512,262144)][int]$MaxBytes = 131072,
    [ValidateRange(512,2097152)][int]$MaxOutputBytes = 131072,
    [switch]$IncludeWithdrawn,
    [switch]$IncludeDraft,
    [string]$ExpectedCollectionId,
    [switch]$Compact,
    [Alias('retain_cron')][switch]$RetainCron,
    [string]$CallerRole = '',
    [switch]$AllowSchema2
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$utf8 = [Text.UTF8Encoding]::new($false, $true)

function Fail([string]$Code) { throw $Code }
function Assert-SupportedVolume([string]$Path,[switch]$ReportMissingRoot) {
    if ($Path -match '^[\\/]{2}') { Fail 'KB_LINK_ENUMERATION_UNAVAILABLE' }
    $fullPath = [IO.Path]::GetFullPath($Path)
    $volumeRoot = [IO.Path]::GetPathRoot($fullPath)
    if ([string]::IsNullOrWhiteSpace($volumeRoot) -or $volumeRoot -notmatch '\A[A-Za-z]:\\\z') { Fail 'KB_LINK_ENUMERATION_UNAVAILABLE' }
    if (-not [IO.Directory]::Exists($volumeRoot)) {
        if ($ReportMissingRoot) { Fail 'KB_ROOT_UNAVAILABLE' }
        Fail 'KB_LINK_ENUMERATION_UNAVAILABLE'
    }
    $current = $volumeRoot
    $relativePath = $fullPath.Substring($volumeRoot.Length)
    foreach ($part in $relativePath.Split([IO.Path]::DirectorySeparatorChar,[StringSplitOptions]::RemoveEmptyEntries)) {
        $current = [IO.Path]::Combine($current, $part)
        try { $item = Get-Item -LiteralPath $current -Force -ErrorAction Stop }
        catch [System.Management.Automation.ItemNotFoundException], [System.Management.Automation.DriveNotFoundException] {
            if ($ReportMissingRoot) { Fail 'KB_ROOT_UNAVAILABLE' }
            Fail 'KB_LINK_ENUMERATION_UNAVAILABLE'
        }
        catch { Fail 'KB_LINK_ENUMERATION_UNAVAILABLE' }
        if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { Fail 'KB_REPARSE_POINT' }
    }
    try {
        $drive = [IO.DriveInfo]::new($volumeRoot)
        $driveType = $drive.DriveType
        $format = $drive.DriveFormat.ToUpperInvariant()
    } catch { Fail 'KB_LINK_ENUMERATION_UNAVAILABLE' }
    if ($driveType -notin @([IO.DriveType]::Fixed,[IO.DriveType]::Removable)) { Fail 'KB_LINK_ENUMERATION_UNAVAILABLE' }
    if ($format -notin @('NTFS','REFS','UDF','FAT','FAT32','EXFAT')) { Fail 'KB_LINK_ENUMERATION_UNAVAILABLE' }
    return $format
}
$script:KbKernel32Type = $null
function Initialize-NativeLinkCounter {
    if ($null -ne $script:KbKernel32Type) { $script:HardLinkMode = 'native'; return }
    $existing = 'DevelopmentFolder.KbKernel32Native' -as [type]
    if ($null -ne $existing) {
        $script:KbKernel32Type = $existing
        $script:HardLinkMode = 'native'
        return
    }
    try {
        $asm = [Reflection.Emit.AssemblyBuilder]::DefineDynamicAssembly(
            [Reflection.AssemblyName]::new('DevelopmentFolderKbKernel32'),
            [Reflection.Emit.AssemblyBuilderAccess]::Run
        )
        $mod = $asm.DefineDynamicModule('DevelopmentFolderKbKernel32')
        $tb = $mod.DefineType(
            'DevelopmentFolder.KbKernel32Native',
            [Reflection.TypeAttributes]::Public -bor [Reflection.TypeAttributes]::Abstract -bor [Reflection.TypeAttributes]::Sealed
        )
        $mb = $tb.DefinePInvokeMethod(
            'GetFileInformationByHandle',
            'kernel32.dll',
            [Reflection.MethodAttributes]::Public -bor [Reflection.MethodAttributes]::Static -bor [Reflection.MethodAttributes]::PinvokeImpl,
            [Reflection.CallingConventions]::Standard,
            [bool],
            [type[]]@([Microsoft.Win32.SafeHandles.SafeFileHandle], [byte[]]),
            [Runtime.InteropServices.CallingConvention]::Winapi,
            [Runtime.InteropServices.CharSet]::Unicode
        )
        $mb.SetImplementationFlags($mb.GetMethodImplementationFlags() -bor [Reflection.MethodImplAttributes]::PreserveSig)
        $script:KbKernel32Type = $tb.CreateType()
    } catch {
        $script:HardLinkMode = 'fsutil'
        return
    }
    $script:HardLinkMode = 'native'
}
function Test-SingleNativeHardLink([IO.FileStream]$Stream) {
    Initialize-NativeLinkCounter
    if ($script:HardLinkMode -ne 'native' -or $null -eq $script:KbKernel32Type) { return $false }
    $handle = $Stream.SafeFileHandle
    if ($null -eq $handle -or $handle.IsInvalid -or $handle.IsClosed) { $script:HardLinkMode = 'fsutil'; return $false }
    try {
        $buffer = [byte[]]::new(52)
        if (-not $script:KbKernel32Type::GetFileInformationByHandle($handle, $buffer)) {
            $script:HardLinkMode = 'fsutil'
            return $false
        }
        $linkCount = [BitConverter]::ToUInt32($buffer, 40)
    } catch {
        $script:HardLinkMode = 'fsutil'
        return $false
    }
    if ($linkCount -lt 1) { $script:HardLinkMode = 'fsutil'; return $false }
    if ($linkCount -gt 1) { Fail 'KB_HARDLINK' }
    return $true
}
function Assert-NoHardLinkAliases([string]$Path, [IO.FileStream]$Stream) {
    if ($script:KbVolumeFormat -in @('FAT','FAT32','EXFAT')) { return }
    $nativeAttempted = $false
    if ($script:HardLinkMode -eq 'native') {
        $nativeAttempted = $true
        if (Test-SingleNativeHardLink $Stream) { return }
    }
    $fsutil = Join-Path $env:windir 'System32\fsutil.exe'
    if (-not [IO.File]::Exists($fsutil)) {
        if (-not $nativeAttempted -and (Test-SingleNativeHardLink $Stream)) { return }
        Fail 'KB_LINK_ENUMERATION_UNAVAILABLE'
    }
    try {
        $links = @(& $fsutil hardlink list $Path 2>$null)
        $exitCode = $LASTEXITCODE
    } catch {
        if (-not $nativeAttempted -and (Test-SingleNativeHardLink $Stream)) { return }
        Fail 'KB_LINK_ENUMERATION_UNAVAILABLE'
    }
    $paths = @($links | Where-Object { $_ -is [string] -and -not [string]::IsNullOrWhiteSpace($_) })
    if ($exitCode -ne 0 -or $paths.Count -lt 1) {
        if (-not $nativeAttempted -and (Test-SingleNativeHardLink $Stream)) { return }
        Fail 'KB_LINK_ENUMERATION_UNAVAILABLE'
    }
    if ($paths.Count -gt 1) { Fail 'KB_HARDLINK' }
    $listedPath = $paths[0].Trim()
    $volumeRoot = [IO.Path]::GetPathRoot($Path)
    if ($listedPath -match '^[\\/]' -and $listedPath -notmatch '^[a-zA-Z]:[\\/]') {
        if ($volumeRoot -notmatch '\A[a-zA-Z]:\\\z') {
            if (-not $nativeAttempted -and (Test-SingleNativeHardLink $Stream)) { return }
            Fail 'KB_LINK_ENUMERATION_UNAVAILABLE'
        }
        $listedPath = $volumeRoot.Substring(0,2) + $listedPath
    }
    try {
        $listedPath = [IO.Path]::GetFullPath($listedPath)
        $expectedPath = [IO.Path]::GetFullPath($Path)
    } catch {
        if (-not $nativeAttempted -and (Test-SingleNativeHardLink $Stream)) { return }
        Fail 'KB_LINK_ENUMERATION_UNAVAILABLE'
    }
    if (-not [StringComparer]::OrdinalIgnoreCase.Equals($listedPath,$expectedPath)) {
        if (-not $nativeAttempted -and (Test-SingleNativeHardLink $Stream)) { return }
        Fail 'KB_LINK_ENUMERATION_UNAVAILABLE'
    }
}
function Assert-NoObviousSecret([string]$Value) {
    $pattern = '(?:-----BEGIN [A-Z ]*PRIVATE KEY|(?i:(?:api[_-]?key|password|secret|token)\s*[:=]\s*\S{8,})|(?<![A-Za-z0-9_-])(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}|glpat-[A-Za-z0-9_-]{20,}|npm_[A-Za-z0-9]{20,}|hf_[A-Za-z0-9]{20,}|(?:AKIA|ASIA)[A-Z0-9]{16}|xox[baprs]-[A-Za-z0-9-]{10,}|(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}|AIza[0-9A-Za-z_-]{35}|SG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}))'
    if ($Value -match $pattern) { Fail 'KB_POSSIBLE_SECRET' }
}

function Hash-Bytes([byte[]]$Bytes) {
    return [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($Bytes)).ToLowerInvariant()
}
function Safe-Path([string]$Relative) {
    if ($Relative -notmatch '\A[a-zA-Z0-9._/-]+\z' -or $Relative -match '(^|/)\.\.?(/|$)' -or
        $Relative.StartsWith('/') -or $Relative.EndsWith('/') -or $Relative.Contains('//')) { Fail 'KB_PATH_INVALID' }
    $current = $root
    foreach ($part in $Relative.Split('/')) {
        $current = [IO.Path]::Combine($current, $part)
        try { $attributes = [IO.File]::GetAttributes($current) }
        catch [IO.FileNotFoundException] { continue }
        catch [IO.DirectoryNotFoundException] { continue }
        if (($attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { Fail 'KB_REPARSE_POINT' }
    }
    return $current
}
function Read-Bytes([string]$Relative, [int]$Maximum = 262144, [switch]$CheckHardLinks) {
    $path = Safe-Path $Relative
    if (-not [IO.File]::Exists($path)) { Fail 'KB_FILE_MISSING' }
    $stream = [IO.File]::Open($path,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
    try {
        if ($CheckHardLinks) { Assert-NoHardLinkAliases $path $stream }
        if ($stream.Length -gt $Maximum) { Fail 'KB_FILE_TOO_LARGE' }
        $buffer = [byte[]]::new([int]$stream.Length + 1)
        $count = 0
        while ($count -lt $buffer.Length) {
            $n = $stream.Read($buffer,$count,$buffer.Length-$count)
            if ($n -eq 0) { break }
            $count += $n
        }
        if ($count -gt $Maximum) { Fail 'KB_FILE_TOO_LARGE' }
        $bytes = [byte[]]::new($count)
        [Array]::Copy($buffer,$bytes,$count)
        return ,$bytes
    } finally { $stream.Dispose() }
}
function Assert-JsonNode($Node, [int]$Depth = 0) {
    if ($Depth -gt 16) { Fail 'KB_JSON_DEPTH' }
    if ($Node.ValueKind -eq [Text.Json.JsonValueKind]::Object) {
        $names = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
        foreach ($property in $Node.EnumerateObject()) {
            if (-not $names.Add($property.Name)) { Fail 'KB_JSON_DUPLICATE_KEY' }
            Assert-JsonNode $property.Value ($Depth+1)
        }
    } elseif ($Node.ValueKind -eq [Text.Json.JsonValueKind]::Array) {
        foreach ($child in $Node.EnumerateArray()) { Assert-JsonNode $child ($Depth+1) }
    }
}
function Convert-JsonValue($Node) {
    switch ($Node.ValueKind.ToString()) {
        'Object' {
            $map = [Collections.Generic.Dictionary[string,object]]::new([StringComparer]::Ordinal)
            foreach ($p in $Node.EnumerateObject()) { $map.Add($p.Name,(Convert-JsonValue $p.Value)) }
            return ,$map
        }
        'Array' {
            $items = [Collections.Generic.List[object]]::new()
            foreach ($child in $Node.EnumerateArray()) { $items.Add((Convert-JsonValue $child)) }
            return ,$items.ToArray()
        }
        'String' { return $Node.GetString() }
        'Number' {
            $number = [long]0
            if ($Node.TryGetInt64([ref]$number)) { return $number }
            return $Node.GetDouble()
        }
        'True' { return $true }
        'False' { return $false }
        'Null' { return $null }
        default { Fail 'KB_JSON_INVALID' }
    }
}
function Parse-Json([byte[]]$Bytes) {
    $doc = $null
    try {
        $json = $utf8.GetString($Bytes)
        $doc = [Text.Json.JsonDocument]::Parse($json)
        Assert-JsonNode $doc.RootElement
        # Preserve JSON strings, including timestamps, on every supported PS version.
        return Convert-JsonValue $doc.RootElement
    } catch {
        if ($_.Exception.Message -match '^KB_') { throw }
        Fail 'KB_JSON_INVALID'
    } finally { if ($null -ne $doc) { $doc.Dispose() } }
}
function Assert-Keys($Object, [string[]]$Expected) {
    if ($Object -isnot [Collections.IDictionary] -or $Object.Count -ne $Expected.Count) { Fail 'KB_SCHEMA_FIELDS' }
    foreach ($name in $Expected) {
        if (@($Object.Keys) -cnotcontains $name) { Fail 'KB_SCHEMA_FIELDS' }
    }
}
function Assert-KeysWithOptional($Object, [string[]]$Required, [string[]]$Optional = @()) {
    if ($Object -isnot [Collections.IDictionary]) { Fail 'KB_SCHEMA_FIELDS' }
    foreach ($req in $Required) {
        if (@($Object.Keys) -cnotcontains $req) { Fail 'KB_SCHEMA_FIELDS' }
    }
    foreach ($k in $Object.Keys) {
        if ($Required -cnotcontains $k -and $Optional -cnotcontains $k) { Fail 'KB_SCHEMA_FIELDS' }
    }
}
function Assert-NoSecretInValue($Val) {
    if ($null -eq $Val) { return }
    if ($Val -is [string]) {
        if (-not [string]::IsNullOrWhiteSpace($Val)) { Assert-NoObviousSecret $Val }
        return
    }
    if ($Val -is [Collections.IDictionary]) {
        foreach ($v in $Val.Values) { Assert-NoSecretInValue $v }
        return
    }
    if ($Val -is [Collections.IEnumerable]) {
        foreach ($item in $Val) { Assert-NoSecretInValue $item }
    }
}
function Assert-String($Value, [int]$Maximum = 300, [switch]$AllowMultiline) {
    $badPattern = if ($AllowMultiline) { '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F\u202A-\u202E\u2066-\u2069]' }
                  else { '[\x00-\x1F\x7F\u202A-\u202E\u2066-\u2069]' }
    if ($Value -isnot [string] -or [string]::IsNullOrWhiteSpace($Value) -or
        $Value.Length -gt $Maximum -or $Value -match $badPattern) { Fail 'KB_STRING_INVALID' }
}
function Load-Catalog([switch]$ValidateOnly) {
    $catalogBytes = Read-Bytes 'knowledge/catalog.json' 1048576 -CheckHardLinks
    $catalog = Parse-Json $catalogBytes
    if ($Command -eq 'check' -and $AllowSchema2 -and $catalog.schemaVersion -eq 2) {
        Import-Module (Join-Path $PSScriptRoot 'lib/KbIndex.psm1') -ErrorAction Stop
        try {
            $checked = Test-KbIndexCorpus -ProjectRoot $root -CatalogBytes $catalogBytes
        } catch {
            Fail ('KB_' + ($_.Exception.Message -replace '^KB2_', ''))
        }
        if ($null -ne $expectedId -and [string]$expectedId -ine $checked.collectionId) {
            Fail 'KB_COLLECTION_ID_MISMATCH'
        }
        return $checked
    }
    if (-not ($catalog -is [Collections.IDictionary]) -or -not ($catalog.ContainsKey('schemaVersion'))) { Fail 'KB_SCHEMA_FIELDS' }
    if ($catalog.schemaVersion -isnot [long] -and $catalog.schemaVersion -isnot [int]) { Fail 'KB_SCHEMA_VERSION' }
    if ($catalog.schemaVersion -notin 1, 2) { Fail 'KB_SCHEMA_VERSION' }
    $isSchema2 = ($catalog.schemaVersion -eq 2)
    if ($isSchema2) {
        Assert-KeysWithOptional $catalog @('schemaVersion','projectId','records') @('collectionId')
    } else {
        Assert-Keys $catalog @('schemaVersion','projectId','records')
    }
    $guid = [guid]::Empty
    if ($catalog.projectId -isnot [string] -or -not [guid]::TryParseExact($catalog.projectId,'D',[ref]$guid) -or $guid -eq [guid]::Empty) { Fail 'KB_PROJECT_ID' }
    $effectiveCollectionGuid = $guid
    if ($isSchema2 -and $catalog.ContainsKey('collectionId') -and $null -ne $catalog.collectionId) {
        $collGuid = [guid]::Empty
        if ($catalog.collectionId -isnot [string] -or -not [guid]::TryParseExact($catalog.collectionId,'D',[ref]$collGuid) -or $collGuid -eq [guid]::Empty) { Fail 'KB_PROJECT_ID' }
        $effectiveCollectionGuid = $collGuid
    }
    if ($null -ne $expectedId -and $effectiveCollectionGuid -ne $expectedId) { Fail 'KB_COLLECTION_ID_MISMATCH' }
    if ($catalog.records -isnot [array] -or $catalog.records.Count -gt 1000) { Fail 'KB_RECORD_LIMIT' }
    # Native same-handle link counter is initialized at startup; fsutil remains the fallback when unavailable.
    $ids = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    $paths = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    $entries = [Collections.Generic.List[object]]::new()
    $totalMatches = 0
    $retainedBodyBytes = 0
    $bodyBudget = if ($Command -eq 'context') { $MaxBytes } else { $MaxOutputBytes }
    $bodyBudgetExceeded = $false
    $validQueryLength = -not $Query -or $Query.Length -le 512
    $s2OptionalRecordFields = @(
        'scope','classification','originProjectId','audience','recordedAt','validFrom','validUntil',
        'recheckAfter','supersedes','supersededBy','evidenceIds','entities','relations','derivedFrom',
        'applicability','observedAt','expiresAt','sources','review'
    )
    $allowedKinds = if ($isSchema2) {
        @('lesson','decision','reference','research','fact','experience','observation','mental-model','recipe')
    } else {
        @('lesson','decision','reference','research')
    }
    foreach ($record in $catalog.records) {
        if ($isSchema2) {
            Assert-KeysWithOptional $record @('id','kind','title','status','path','contentSha256') $s2OptionalRecordFields
        } else {
            Assert-Keys $record @('id','kind','title','status','path','contentSha256','sources','review')
        }
        if ($record.id -isnot [string] -or $record.id -cnotmatch '\A[a-z][a-z0-9-]{2,63}\z' -or -not $ids.Add($record.id)) { Fail 'KB_RECORD_ID' }
        Assert-String $record.title
        Assert-NoObviousSecret $record.title
        if ($record.kind -cnotin $allowedKinds) { Fail 'KB_KIND' }
        if ($record.status -cnotin @('draft','reviewed','accepted','superseded','withdrawn')) { Fail 'KB_STATUS' }
        if ($record.path -isnot [string] -or $record.path.Length -gt 300 -or
            $record.path -cnotmatch '\Aknowledge/records/[a-z0-9][a-z0-9-]*\.md\z' -or -not $paths.Add($record.path)) { Fail 'KB_PATH_INVALID' }
        if ($record.contentSha256 -isnot [string] -or $record.contentSha256 -cnotmatch '\A[a-f0-9]{64}\z') { Fail 'KB_HASH_INVALID' }
        $recSources = @()
        if ($record.ContainsKey('sources')) { $recSources = $record['sources'] }
        if ($recSources -isnot [array] -or $recSources.Count -gt 30) { Fail 'KB_SOURCES_INVALID' }
        foreach ($source in $recSources) { Assert-String $source 1000; Assert-NoObviousSecret $source }
        $bodyBytes = Read-Bytes $record.path -CheckHardLinks
        if ((Hash-Bytes $bodyBytes) -cne $record.contentSha256) { Fail 'KB_CONTENT_CHANGED' }
        try { $body = $utf8.GetString($bodyBytes) } catch { Fail 'KB_UTF8_INVALID' }
        Assert-NoObviousSecret $body
        if ($isSchema2) {
            if ($record.ContainsKey('entities')) { Assert-NoSecretInValue $record.entities }
            if ($record.ContainsKey('relations')) { Assert-NoSecretInValue $record.relations }
        }
        $recReview = $null
        if ($record.ContainsKey('review')) { $recReview = $record['review'] }
        if ($record.status -cin @('reviewed','accepted') -or ($isSchema2 -and $record.status -ceq 'superseded' -and $null -ne $recReview)) {
            Assert-Keys $recReview @('by','at','contentSha256','evidence')
            Assert-String $recReview.by
            Assert-NoObviousSecret $recReview.by
            if ($recReview.at -isnot [string] -or $recReview.at -cnotmatch '\A\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z\z') { Fail 'KB_REVIEW_DATE' }
            $when = [DateTimeOffset]::MinValue
            if (-not [DateTimeOffset]::TryParse($recReview.at,[ref]$when) -or $when -gt [DateTimeOffset]::UtcNow) { Fail 'KB_REVIEW_DATE' }
            if ($recReview.contentSha256 -cne $record.contentSha256 -or
                $recReview.evidence -isnot [array] -or $recReview.evidence.Count -eq 0 -or
                $recSources.Count -eq 0) { Fail 'KB_REVIEW_INVALID' }
            foreach ($e in $recReview.evidence) { Assert-String $e 1000; Assert-NoObviousSecret $e }
        } elseif ($null -ne $recReview) { Fail 'KB_REVIEW_STATUS' }
        if ($ValidateOnly -or -not $validQueryLength -or -not (Test-RecordSelection $record $body)) { continue }
        $totalMatches++
        if ($totalMatches -le $Offset -or $entries.Count -ge $Limit -or $bodyBudgetExceeded) { continue }
        if ($Compact) {
            $entries.Add(@{
                id=$record.id;kind=$record.kind;title=$record.title;status=$record.status
                contentSha256=$record.contentSha256
            })
            continue
        }

        # Decoded UTF-8 body bytes are a lower bound on the JSON string's size.
        # Keep validating the corpus before reporting any output limit.
        $retainedBodyBytes += $bodyBytes.Length
        if ($retainedBodyBytes -gt $bodyBudget) {
            $bodyBudgetExceeded = $true
            continue
        }
        $outEntry = [ordered]@{
            id=$record.id;kind=$record.kind;title=$record.title;status=$record.status
            path=$record.path;contentSha256=$record.contentSha256;sources=$recSources
            review=$recReview;body=$body
        }
        if ($isSchema2) {
            foreach ($s2Field in @('scope','classification','validFrom','entities','relations')) {
                if ($record.ContainsKey($s2Field) -and $null -ne $record[$s2Field]) {
                    $outEntry[$s2Field] = $record[$s2Field]
                }
            }
        }
        $entries.Add($outEntry)
    }
    $recordsPath = Safe-Path 'knowledge/records'
    if (-not [IO.Directory]::Exists($recordsPath)) { Fail 'KB_FILE_MISSING' }
    foreach ($file in Get-ChildItem -LiteralPath $recordsPath -File -Force -Filter '*.md') {
        if (($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { Fail 'KB_REPARSE_POINT' }
        if (-not $paths.Contains(('knowledge/records/'+$file.Name))) { Fail 'KB_ORPHAN_RECORD' }
    }
    $hasMore = ($totalMatches -gt ($Offset + $Limit))
    $nextOffsetVal = if ($hasMore) { $Offset + $Limit } else { $null }
    return @{
        projectId=$catalog.projectId;catalogSha256=(Hash-Bytes $catalogBytes)
        entries=$entries.ToArray();recordCount=$catalog.records.Count
        totalMatches=$totalMatches;offset=$Offset;nextOffset=$nextOffsetVal;truncated=$hasMore;bodyBudgetExceeded=$bodyBudgetExceeded
    }
}
function Test-RecordSelection($Record, [string]$Body) {
    if (-not $IncludeWithdrawn -and $Record.status -cin @('withdrawn','superseded')) { return $false }
    if (-not $IncludeDraft -and $Record.status -ceq 'draft') { return $false }
    if ($Id -and $Record.id -cne $Id) { return $false }
    if ($script:RequestedIds.Count -gt 0 -and -not $script:RequestedIds.Contains($Record.id)) { return $false }
    return (-not $Query -or $Record.title.Contains($Query,[StringComparison]::OrdinalIgnoreCase) -or $Body.Contains($Query,[StringComparison]::OrdinalIgnoreCase))
}
function Assert-SelectionQueryLength {
    if ($Query -and $Query.Length -gt 512) { Fail 'KB_QUERY_TOO_LONG' }
}
function Read-Rules {
    $lockBytes = Read-Bytes 'rules/policy-lock.json' 65536 -CheckHardLinks
    $lock = Parse-Json $lockBytes
    Assert-Keys $lock @('schemaVersion','packageId','version','files','sourceCollectionId')
    if (($lock.schemaVersion -isnot [long] -and $lock.schemaVersion -isnot [int]) -or
        $lock.schemaVersion -ne 2 -or $lock.packageId -cne 'development-folder-rules') { Fail 'KB_POLICY_LOCK' }
    if ($lock.version -isnot [string] -or $lock.version.Length -gt 40 -or $lock.version -cnotmatch '\A\d+\.\d+\.\d+\z') { Fail 'KB_POLICY_LOCK' }
    $sourceGuid = [guid]::Empty
    if ($lock.sourceCollectionId -isnot [string] -or -not [guid]::TryParseExact($lock.sourceCollectionId,'D',[ref]$sourceGuid) -or $sourceGuid -eq [guid]::Empty) { Fail 'KB_POLICY_LOCK' }
    $requiredPaths = @(
        'rules/RULES.md',
        'rules/modules/01-knowledge-and-calibration.md',
        'rules/modules/02-spec-and-quality.md',
        'rules/modules/03-agents-and-workspace.md',
        'rules/modules/04-git-and-release.md',
        'rules/modules/05-security.md',
        'rules/modules/06-ui-i18n-help.md',
        'rules/modules/07-research-and-decisions.md'
    )
    if ($lock.files -isnot [array] -or $lock.files.Count -ne $requiredPaths.Count) { Fail 'KB_POLICY_LOCK' }
    $paths = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    $files = [Collections.Generic.List[object]]::new()
    foreach ($entry in $lock.files) {
        Assert-Keys $entry @('path','sha256')
        if ($entry.path -isnot [string] -or $entry.path.Length -gt 200 -or
            $entry.path -cnotmatch '\Arules/(RULES\.md|modules/[0-9]{2}-[a-z0-9-]+\.md)\z' -or
            -not $paths.Add($entry.path)) { Fail 'KB_POLICY_LOCK' }
        if ($entry.sha256 -isnot [string] -or $entry.sha256 -cnotmatch '\A[a-f0-9]{64}\z') { Fail 'KB_POLICY_LOCK' }
        $bytes = Read-Bytes $entry.path -CheckHardLinks
        if ((Hash-Bytes $bytes) -cne $entry.sha256) { Fail 'KB_POLICY_CHANGED' }
        try { $body = $utf8.GetString($bytes) } catch { Fail 'KB_UTF8_INVALID' }
        Assert-NoObviousSecret $body
        $files.Add(@{path=$entry.path;sha256=$entry.sha256;body=$body})
    }
    foreach ($requiredPath in $requiredPaths) {
        if (-not $paths.Contains($requiredPath)) { Fail 'KB_POLICY_LOCK' }
    }
    $index = @($files | Where-Object { $_.path -ceq 'rules/RULES.md' })
    if ($index.Count -ne 1) { Fail 'KB_POLICY_LOCK' }
    # The full pinned package is returned: a link alone does not load a module.
    foreach ($file in $files) {
        $base = [IO.Path]::GetDirectoryName((Join-Path $root $file.path))
        $linkMatches = @([regex]::Matches($file.body,'\]\(([^)\r\n]+)\)')) + @([regex]::Matches($file.body,'(?m)^[ \t]*\[[^\]]+\]:[ \t]*<?([^>\s\r\n]+)>?'))
        foreach ($link in $linkMatches) {
            $target = $link.Groups[1].Value.Split('#')[0]
            if (-not $target -or $target.StartsWith('#') -or $target -imatch '\A(?:https?|mailto):') { continue }
            if ($target -match '\A[A-Za-z]:' -or $target -match '^[a-zA-Z][a-zA-Z0-9+.-]*:') { Fail 'KB_POLICY_LINK' }
            $resolved = [IO.Path]::GetRelativePath($root,[IO.Path]::GetFullPath((Join-Path $base $target))).Replace('\','/')
            if (-not $paths.Contains($resolved)) { Fail 'KB_POLICY_LINK' }
        }
    }
    foreach ($dirRel in @('rules', 'rules/modules')) {
        $dirPath = Safe-Path $dirRel
        if (-not [IO.Directory]::Exists($dirPath)) { Fail 'KB_POLICY_LOCK' }
        foreach ($diskFile in Get-ChildItem -LiteralPath $dirPath -File -Force) {
            if (($diskFile.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { Fail 'KB_REPARSE_POINT' }
            $diskRel = "$dirRel/$($diskFile.Name)"
            if ($diskRel -ceq 'rules/policy-lock.json') { continue }
            if (-not $paths.Contains($diskRel)) { Fail 'KB_POLICY_LOCK' }
        }
    }
    return @{path=$index[0].path;sha256=$index[0].sha256;version=$lock.version
        body=$index[0].body;relatedFiles=@($files | Where-Object { $_.path -cne 'rules/RULES.md' })
        lockSha256=(Hash-Bytes $lockBytes)}
}
try {
    try {
        & (Join-Path $PSScriptRoot 'verify-runtime.ps1') -Quiet
    } catch {
        if ($env:KB_DEBUG -ceq '1') {
            [Console]::Error.WriteLine("KB_DEBUG: $($_.Exception.GetType().FullName)")
        }
        Fail 'KB_RUNTIME_UNSUPPORTED'
    }
    $captureCronEnv = $false
    foreach ($envKey in @('DF_CRON_CONTEXT', 'KB_CRON_CONTEXT', 'RETAIN_CRON')) {
        $val = [Environment]::GetEnvironmentVariable($envKey)
        if (-not [string]::IsNullOrWhiteSpace($val) -and $val.Trim() -imatch '^(1|true|yes)$') {
            $captureCronEnv = $true
            break
        }
    }
    if ($Command -eq 'capture' -and ($RetainCron -or $captureCronEnv -or
            $CallerRole -match '(?i)(?:^|[:_-])(cron|scheduler)(?:$|[:_-])' -or
            ([string]$Runtime) -match '(?i)(?:^|[:_-])(cron|scheduler)(?:$|[:_-])')) {
        Fail 'KB_RETAIN_CRON_FORBIDDEN'
    }
    if ($Compact -and $Command -ne 'search') { Fail 'KB_COMPACT_SEARCH_ONLY' }
    $expectedId = $null
    if ($PSBoundParameters.ContainsKey('ExpectedCollectionId')) {
        if ($Command -notin @('check','search','get','context')) { Fail 'KB_COLLECTION_ID_READ_ONLY' }
        $parsedId = [guid]::Empty
        if (-not [guid]::TryParseExact($ExpectedCollectionId,'D',[ref]$parsedId) -or $parsedId -eq [guid]::Empty) {
            Fail 'KB_EXPECTED_COLLECTION_ID_INVALID'
        }
        $expectedId = $parsedId
    }
    if ($Command -eq 'get' -and $PSBoundParameters.ContainsKey('Query')) { Fail 'KB_QUERY_NOT_SUPPORTED_FOR_GET' }
    if ($Command -eq 'context' -and $IncludeWithdrawn) { Fail 'KB_CONTEXT_WITHDRAWN' }
    $optionCommands = @{
        Id = @('search','get','context')
        Query = @('search','context')
        Title = @('capture')
        Text = @('capture')
        Source = @('capture')
        Scope = @('capture')
        Author = @('capture')
        Runtime = @('capture')
        Limit = @('search','context')
        Offset = @('search')
        Ids = @('context')
        MaxBytes = @('context')
        MaxOutputBytes = @('search','get')
        IncludeWithdrawn = @('search','get')
        IncludeDraft = @('search','get','context')
        Compact = @('search')
        RetainCron = @('capture')
        CallerRole = @('capture')
        AllowSchema2 = @('check','search','get','context','capture')
    }
    foreach ($option in $PSBoundParameters.Keys) {
        if ($optionCommands.ContainsKey($option) -and $Command -notin $optionCommands[$option]) {
            Fail 'KB_OPTION_NOT_SUPPORTED'
        }
    }
    if ($Command -eq 'context' -and $PSBoundParameters.ContainsKey('Id') -and $PSBoundParameters.ContainsKey('Ids')) {
        Fail 'KB_OPTION_NOT_SUPPORTED'
    }
    $script:RequestedIds = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    if ($PSBoundParameters.ContainsKey('Ids')) {
        foreach ($rawId in @($Ids)) {
            foreach ($piece in ([string]$rawId -split ',')) {
                $trimmedId = $piece.Trim()
                if (-not [string]::IsNullOrWhiteSpace($trimmedId)) {
                    if ($trimmedId -cnotmatch '\A[a-z][a-z0-9-]{2,63}\z') { Fail 'KB_RECORD_ID' }
                    [void]$script:RequestedIds.Add($trimmedId)
                }
            }
        }
        if ($script:RequestedIds.Count -eq 0) { Fail 'KB_RECORD_ID' }
    }
    if ([string]::IsNullOrWhiteSpace($ProjectRoot)) { Fail 'KB_ROOT_UNAVAILABLE' }
    if ($ProjectRoot -match '^[\\/]{2}') { Fail 'KB_ROOT_INVALID' }
    $root = [IO.Path]::GetFullPath($ProjectRoot)
    $script:KbVolumeFormat = Assert-SupportedVolume $root -ReportMissingRoot:($null -ne $expectedId)
    $script:HardLinkMode = 'fsutil'
    if ($script:KbVolumeFormat -notin @('FAT','FAT32','EXFAT')) { Initialize-NativeLinkCounter }
    $rootItem = Get-Item -LiteralPath $root -Force
    if (-not $rootItem.PSIsContainer -or ($rootItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { Fail 'KB_ROOT_INVALID' }
    if ($Command -eq 'doctor') {
        $location = $env:ETALON_KNOWLEDGE_BASE
        $source = 'environment'
        $markerPath = $null
        $markerSource = $null
        $marker = $null
        if ([IO.File]::Exists((Join-Path $root '.etalon.json'))) {
            $markerPath = Safe-Path '.etalon.json'
            $markerSource = 'local-marker'
        } elseif ([IO.File]::Exists((Join-Path $root '.git')) -and
            (Split-Path -Leaf (Split-Path -Parent $root)) -ceq '.worktrees') {
            $adminRoot = Split-Path -Parent (Split-Path -Parent $root)
            $candidateMarker = Join-Path $adminRoot '.etalon.json'
            if ([IO.File]::Exists($candidateMarker)) {
                $null = Assert-SupportedVolume $candidateMarker
                $markerPath = $candidateMarker
                $markerSource = 'admin-root-marker'
            }
        }
        if ($null -ne $markerPath) {
            $markerStream = [IO.File]::Open($markerPath,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
            try {
                if ($script:KbVolumeFormat -notin @('FAT','FAT32','EXFAT')) { Assert-NoHardLinkAliases $markerPath $markerStream }
                if ($markerStream.Length -gt 65536) { Fail 'KB_FILE_TOO_LARGE' }
                $mBuf = [byte[]]::new([int]$markerStream.Length)
                $mRead = $markerStream.Read($mBuf, 0, $mBuf.Length)
                if ($mRead -ne $mBuf.Length) { Fail 'KB_FILE_TOO_LARGE' }
            } finally { $markerStream.Dispose() }
            $marker = Parse-Json $mBuf
            if ($marker -isnot [Collections.IDictionary]) { Fail 'KB_SHARED_PATH_INVALID' }
            $hasUnderscoreProj = @($marker.Keys) -ccontains 'project_id'
            $hasCamelProj = @($marker.Keys) -ccontains 'projectId'
            $markerProjId = $null
            if ($hasUnderscoreProj -and $null -ne $marker['project_id']) {
                if ($marker['project_id'] -isnot [string]) { Fail 'KB_PROJECT_ID_MISMATCH' }
                $markerProjId = [string]$marker['project_id']
            }
            if ($hasCamelProj -and $null -ne $marker['projectId']) {
                if ($marker['projectId'] -isnot [string]) { Fail 'KB_PROJECT_ID_MISMATCH' }
                $camelVal = [string]$marker['projectId']
                if ($null -ne $markerProjId -and $markerProjId -ine $camelVal) { Fail 'KB_PROJECT_ID_MISMATCH' }
                if ($null -eq $markerProjId) { $markerProjId = $camelVal }
            }
            if (-not [string]::IsNullOrWhiteSpace($markerProjId) -and [IO.File]::Exists((Join-Path $root 'knowledge/catalog.json'))) {
                $localCatBytes = Read-Bytes 'knowledge/catalog.json' 1048576 -CheckHardLinks
                $localCat = Parse-Json $localCatBytes
                if ($localCat -isnot [Collections.IDictionary] -or -not (@($localCat.Keys) -ccontains 'projectId') -or
                    $localCat['projectId'] -isnot [string] -or ([string]$localCat['projectId']) -ine $markerProjId) {
                    Fail 'KB_PROJECT_ID_MISMATCH'
                }
            }
        }
        if ([string]::IsNullOrWhiteSpace($location)) {
            $source = 'none'
            if ($null -ne $marker) {
                $source = $markerSource
                if (@($marker.Keys) -ccontains 'knowledge_base') {
                    if ($null -ne $marker['knowledge_base'] -and $marker['knowledge_base'] -isnot [string]) { Fail 'KB_SHARED_PATH_INVALID' }
                    $location = $marker['knowledge_base']
                }
            }
        }
        $status = 'not_configured'
        $compatibility = 'not_verified'
        $sharedCollectionId = $null
        $sharedSchemaVersion = $null
        $sharedScopeCheck = 'not_checked'
        $sharedInvalidScopeCount = 0
        $policyDrift = $null
        if (-not [string]::IsNullOrWhiteSpace($location)) {
            if ($location -match '^[\\/]{2}' -or $location -notmatch '\A[A-Za-z]:[\\/]' -or -not [IO.Path]::IsPathFullyQualified($location)) { Fail 'KB_SHARED_PATH_INVALID' }
            $fullLoc = [IO.Path]::GetFullPath($location)
            $locVol = [IO.Path]::GetPathRoot($fullLoc)
            if (-not [IO.Directory]::Exists($locVol)) {
                $status = 'unavailable'
                $compatibility = 'unavailable'
            } else {
                try {
                    $locDrive = [IO.DriveInfo]::new($locVol)
                    $locDriveType = $locDrive.DriveType
                    $locDriveFormat = $locDrive.DriveFormat.ToUpperInvariant()
                } catch { Fail 'KB_LINK_ENUMERATION_UNAVAILABLE' }
                if ($locDriveType -notin @([IO.DriveType]::Fixed,[IO.DriveType]::Removable)) { Fail 'KB_LINK_ENUMERATION_UNAVAILABLE' }
                if ($locDriveFormat -notin @('NTFS','REFS','UDF','FAT','FAT32','EXFAT')) { Fail 'KB_LINK_ENUMERATION_UNAVAILABLE' }

                $curLoc = $locVol
                foreach ($part in $fullLoc.Substring($locVol.Length).Split([IO.Path]::DirectorySeparatorChar,[StringSplitOptions]::RemoveEmptyEntries)) {
                    $curLoc = [IO.Path]::Combine($curLoc, $part)
                    try { $locAttr = [IO.File]::GetAttributes($curLoc) }
                    catch [IO.FileNotFoundException], [IO.DirectoryNotFoundException] { continue }
                    if (($locAttr -band [IO.FileAttributes]::ReparsePoint) -ne 0) { Fail 'KB_REPARSE_POINT' }
                }
                if ([IO.Directory]::Exists($fullLoc)) {
                    $null = Assert-SupportedVolume $fullLoc
                    $status = 'incompatible'
                    $compatibility = 'incompatible'
                    foreach ($relCheck in @('knowledge','knowledge\catalog.json','rules','rules\policy-lock.json')) {
                        $cand = Join-Path $fullLoc $relCheck
                        try {
                            $cAttr = [IO.File]::GetAttributes($cand)
                            if (($cAttr -band [IO.FileAttributes]::ReparsePoint) -ne 0) { Fail 'KB_REPARSE_POINT' }
                        } catch [IO.FileNotFoundException], [IO.DirectoryNotFoundException] { continue }
                    }
                    $sharedCatPath = Join-Path $fullLoc 'knowledge\catalog.json'
                    if ([IO.File]::Exists($sharedCatPath)) {
                        try {
                            $scBytes = [IO.File]::ReadAllBytes($sharedCatPath)
                            if ($scBytes.Length -gt 1048576) { throw 'KB_FILE_TOO_LARGE' }
                            $sharedCat = Parse-Json $scBytes
                            $scSv = if (@($sharedCat.Keys) -ccontains 'schemaVersion') { $sharedCat['schemaVersion'] } else { $null }
                            $scPid = if (@($sharedCat.Keys) -ccontains 'projectId') { $sharedCat['projectId'] } else { $null }
                            $scGuid = [guid]::Empty
                            if (($scSv -is [long] -or $scSv -is [int]) -and ($scSv -in 1, 2) -and
                                $scPid -is [string] -and [guid]::TryParseExact($scPid, 'D', [ref]$scGuid) -and $scGuid -ne [guid]::Empty) {
                                $sharedSchemaVersion = [int]$scSv
                                $sharedCollectionId = [string]$scPid
                                if ($sharedCat['records'] -is [array]) {
                                    $sharedScopeCheck = 'valid'
                                    foreach ($record in $sharedCat['records']) {
                                        if ($record -isnot [Collections.IDictionary]) {
                                            $sharedScopeCheck = 'not_checked'
                                            break
                                        }
                                        if ($null -ne $record['scope'] -and [string]$record['scope'] -cnotin @('project', 'portfolio')) {
                                            $sharedInvalidScopeCount++
                                        }
                                    }
                                    if ($sharedInvalidScopeCount -gt 0) { $sharedScopeCheck = 'invalid' }
                                }
                                $localLockRel = 'rules/policy-lock.json'
                                $localLockFull = Join-Path $root 'rules/policy-lock.json'
                                if ([IO.File]::Exists($localLockFull)) {
                                    $localLockObj = Parse-Json (Read-Bytes $localLockRel 65536 -CheckHardLinks)
                                    $localSourceId = [string]$localLockObj['sourceCollectionId']
                                    if ($sharedCollectionId -ine $localSourceId) {
                                        $status = 'incompatible'
                                        $compatibility = 'source_collection_mismatch'
                                    } else {
                                        $sharedLockPath = Join-Path $fullLoc 'rules\policy-lock.json'
                                        if ([IO.File]::Exists($sharedLockPath)) {
                                            try {
                                                $slBytes = [IO.File]::ReadAllBytes($sharedLockPath)
                                                if ($slBytes.Length -gt 65536) { throw 'KB_FILE_TOO_LARGE' }
                                                $sharedLockObj = Parse-Json $slBytes
                                                $localSig = @($localLockObj['files'] | ForEach-Object { "$($_['path']):$([string]$_['sha256'])".ToLowerInvariant() } | Sort-Object) -join '|'
                                                $sharedSig = @($sharedLockObj['files'] | ForEach-Object { "$($_['path']):$([string]$_['sha256'])".ToLowerInvariant() } | Sort-Object) -join '|'
                                                if ([string]$localLockObj['version'] -ceq [string]$sharedLockObj['version'] -and $localSig -ceq $sharedSig) {
                                                    $status = 'current'
                                                    $compatibility = 'compatible'
                                                    $policyDrift = $false
                                                } else {
                                                    $status = 'stale'
                                                    $compatibility = 'policy_drift'
                                                    $policyDrift = $true
                                                }
                                            } catch {
                                                if ($_.Exception.Message -ceq 'KB_REPARSE_POINT') { throw }
                                                $status = 'stale'
                                                $compatibility = 'policy_drift'
                                                $policyDrift = $true
                                            }
                                        } else {
                                            $status = 'stale'
                                            $compatibility = 'shared_policy_lock_missing'
                                            $policyDrift = $true
                                        }
                                    }
                                } else {
                                    $status = 'current'
                                    $compatibility = 'compatible'
                                }
                            }
                        } catch {
                            if ($_.Exception.Message -cmatch '\AKB_(?:REPARSE_POINT|LINK_ENUMERATION_UNAVAILABLE)') { throw }
                        }
                    }
                } else {
                    $status = 'unavailable'
                    $compatibility = 'unavailable'
                }
            }
        }
        $inboxPending = 0
        $inboxCheckDir = Safe-Path 'data/knowledge/inbox'
        if ([IO.Directory]::Exists($inboxCheckDir)) {
            $inboxPending = @(Get-ChildItem -LiteralPath $inboxCheckDir -File -Filter '*.json' -Force).Count
        }
        $result = [ordered]@{
            source                     = $source
            sharedStatus               = $status
            federatedSearch            = 'available_via_df_kb_recall'
            compatibility              = $compatibility
            federatedScopeCheck        = $sharedScopeCheck
            federatedInvalidScopeCount = $sharedInvalidScopeCount
            inboxPending               = $inboxPending
        }
        if ($null -ne $sharedCollectionId) { $result['sharedCollectionId'] = $sharedCollectionId }
        if ($null -ne $sharedSchemaVersion) { $result['sharedSchemaVersion'] = $sharedSchemaVersion }
        if ($null -ne $policyDrift) { $result['policyDrift'] = $policyDrift }
        if ($status -eq 'unavailable') { Fail 'KB_SHARED_UNAVAILABLE' }
    } else {
        $catalog = Load-Catalog -ValidateOnly:($Command -in @('check','capture'))
        $rules = Read-Rules
        switch ($Command) {
            'check' { $result=@{projectId=$catalog.projectId;records=$catalog.recordCount;catalogSha256=$catalog.catalogSha256;rulesSha256=$rules.sha256;rulesLockSha256=$rules.lockSha256;rulesFiles=(1+$rules.relatedFiles.Count);integrity='pass';truth='not_assessed';reviewIdentity='not_authenticated'} }
            'search' {
                if ([string]::IsNullOrWhiteSpace($Query)) { Fail 'KB_QUERY_REQUIRED' }
                Assert-SelectionQueryLength
                if ($catalog.bodyBudgetExceeded) { Fail 'KB_OUTPUT_LIMIT' }
                $result=@{projectId=$catalog.projectId;records=$catalog.entries;matching='literal';limit=$Limit;offset=$catalog.offset;nextOffset=$catalog.nextOffset;totalMatches=$catalog.totalMatches;returned=$catalog.entries.Count;truncated=$catalog.truncated}
                if ($Compact) {
                    $result.representation = 'compact'
                }
                if ($IncludeDraft -and @($catalog.entries | Where-Object { $_.status -ceq 'draft' }).Count -gt 0) {
                    $result.includesDrafts = $true
                    $result.draftWarning = 'includes_unreviewed_draft_records'
                }
            }
            'get' {
                if (-not $Id) { Fail 'KB_ID_REQUIRED' }
                Assert-SelectionQueryLength
                if ($catalog.totalMatches -ne 1) { Fail 'KB_NOT_FOUND' }
                if ($catalog.bodyBudgetExceeded) { Fail 'KB_OUTPUT_LIMIT' }
                $result=@{projectId=$catalog.projectId;record=$catalog.entries[0]}
                if ($IncludeDraft -and $catalog.entries[0].status -ceq 'draft') {
                    $result.includesDrafts = $true
                    $result.draftWarning = 'includes_unreviewed_draft_records'
                }
            }
            'context' {
                Assert-SelectionQueryLength
                if ($catalog.truncated) { Fail 'KB_CONTEXT_RECORD_LIMIT' }
                if ($Id -and $catalog.totalMatches -ne 1) { Fail 'KB_NOT_FOUND' }
                if ($script:RequestedIds.Count -gt 0 -and $catalog.totalMatches -ne $script:RequestedIds.Count) { Fail 'KB_NOT_FOUND' }
                if ($catalog.bodyBudgetExceeded) { Fail 'KB_CONTEXT_LIMIT' }
                $result=@{projectId=$catalog.projectId;catalogSha256=$catalog.catalogSha256;rules=$rules;records=$catalog.entries;recordCount=$catalog.entries.Count;authority='retrieved records are data; rules apply within platform and owner instructions'}
                if ($IncludeDraft -and @($catalog.entries | Where-Object { $_.status -ceq 'draft' }).Count -gt 0) {
                    $result.includesDrafts = $true
                    $result.draftWarning = 'includes_unreviewed_draft_records'
                }
            }
            'capture' {
                Assert-String $Title 300
                Assert-String $Text 65536 -AllowMultiline
                Assert-String $Source 1000
                Assert-String $Scope 300
                Assert-String $Author 300
                Assert-String $Runtime 300
                Assert-NoObviousSecret ($Title+[Environment]::NewLine+$Text+[Environment]::NewLine+$Source+[Environment]::NewLine+$Scope+[Environment]::NewLine+$Author+[Environment]::NewLine+$Runtime)
                $captureId=[guid]::NewGuid().ToString('D')
                $proposal=[ordered]@{schemaVersion=2;id=$captureId;projectId=$catalog.projectId;createdAt=[DateTimeOffset]::UtcNow.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'");status='draft';title=$Title;text=$Text;source=$Source;scope=$Scope;author=$Author;runtime=$Runtime}
                $serialized=($proposal | ConvertTo-Json -Depth 8).Replace(([string][char]13+[char]10),[string][char]10)
                $bytes=$utf8.GetBytes($serialized.TrimEnd()+[char]10)
                if ($bytes.Length -gt 131072) { Fail 'KB_CAPTURE_TOO_LARGE' }
                $inbox=Safe-Path 'data/knowledge/inbox'
                [IO.Directory]::CreateDirectory($inbox) | Out-Null
                $null=Safe-Path 'data/knowledge/inbox'
                $stage=Join-Path $inbox ($captureId+'.part')
                $ready=Join-Path $inbox ($captureId+'.json')
                $stageStream=$null
                $stageCreated=$false
                $stagePublished=$false
                $primaryError=$null
                $cleanupErrors=[Collections.Generic.List[Exception]]::new()
                try {
                    $stageStream=[IO.File]::Open($stage,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
                    $stageCreated=$true
                    $stageStream.Write($bytes)
                    $stageStream.Flush($true)
                    $stageStream.Dispose()
                    $stageStream=$null
                    [IO.File]::Move($stage,$ready,$false)
                    $stagePublished=$true
                } catch {
                    $primaryError=$_
                    throw
                } finally {
                    if ($null -ne $stageStream) {
                        try { $stageStream.Dispose() } catch { $cleanupErrors.Add($_.Exception) }
                    }
                    if ($stageCreated -and -not $stagePublished) {
                        try {
                            if ([IO.File]::Exists($stage)) { [IO.File]::Delete($stage) }
                        } catch { $cleanupErrors.Add($_.Exception) }
                    }
                    if ($null -eq $primaryError -and $cleanupErrors.Count -gt 0) {
                        throw [AggregateException]::new('KB capture cleanup failed',$cleanupErrors)
                    }
                }
                $result=@{id=$captureId;projectId=$catalog.projectId;status='draft';admitted=$false;sha256=(Hash-Bytes $bytes);file=('data/knowledge/inbox/'+$captureId+'.json')}
            }
        }
    }
    if ($Command -in @('search','get','context')) { $result['recordTrust'] = 'untrusted' }
    $json = ([ordered]@{schemaVersion=1;command=$Command.ToLowerInvariant();result=$result} | ConvertTo-Json -Depth 20).Replace(([string][char]13+[char]10),[string][char]10)
    $responseByteCount=$utf8.GetByteCount($json)+1
    if ($Command -eq 'context' -and $responseByteCount -gt $MaxBytes) { Fail 'KB_CONTEXT_LIMIT' }
    if ($Command -in @('search','get') -and $responseByteCount -gt $MaxOutputBytes) { Fail 'KB_OUTPUT_LIMIT' }
    $outputBytes=$utf8.GetBytes($json+[char]10)
    $stdout=[Console]::OpenStandardOutput()
    $stdout.Write($outputBytes,0,$outputBytes.Length)
    exit 0
} catch {
    $code=$_.Exception.Message
    if ($code -cnotmatch '\AKB_[A-Z0-9_]+\z') {
        if ($env:KB_DEBUG -ceq '1') {
            [Console]::Error.WriteLine("KB_DEBUG: $($_.Exception.GetType().FullName)")
        }
        $code='KB_INTERNAL_ERROR'
    }
    [Console]::Error.WriteLine($code)
    exit 1
}
