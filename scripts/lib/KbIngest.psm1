#Requires -Version 7.6
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

Import-Module (Join-Path $PSScriptRoot 'KbIndex.psm1') -Global -Force

Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

$script:KbIngestUtf8 = [Text.UTF8Encoding]::new($false, $false)
$script:KbIngestUtf8Strict = [Text.UTF8Encoding]::new($false, $true)
$script:KbIngestMaxFileBytes = 5242880L
$script:KbIngestMaxExtractedChars = 60000
$script:KbIngestMaxZipEntries = 500
$script:KbIngestMaxZipUncompressedBytes = 20971520L

function Get-KbIngestCapabilities {
    [CmdletBinding()]
    param()

    return [ordered]@{
        schemaVersion     = 1
        offlineOnly       = $true
        maxFileBytes      = [int]$script:KbIngestMaxFileBytes
        maxExtractedChars = [int]$script:KbIngestMaxExtractedChars
        tiers             = [ordered]@{
            A = @('.md', '.markdown', '.txt', '.json', '.yaml', '.yml', '.toml', '.csv', '.tsv', '.xml', '.html', '.htm', '.ps1', '.psm1', '.py', '.ts', '.tsx', '.js', '.jsx', '.go', '.rs', '.cs', '.dart', '.sql', '.sh', '.ini', '.cfg')
            B = @('.docx', '.pdf')
            C = @('.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.tif', '.tiff', '.svg')
            D = @('.mp3', '.wav', '.m4a', '.ogg', '.flac', '.mp4', '.mov', '.mkv', '.webm', '.avi', '.xlsx', '.pptx', '.zip', '.7z', '.tar', '.gz', '.exe', '.dll', '.bin')
        }
        policy            = [ordered]@{
            externalOcrAsr          = $false
            zipBombProtection       = $true
            xxeProtection           = $true
            pdfActiveContentRefusal = $true
            secretScanRequired      = $true
        }
    }
}

function Assert-KbIngestNoSecret {
    param([Parameter(Mandatory)][string]$Text)

    $pattern = '(?:-----BEGIN [A-Z ]*PRIVATE KEY|(?i:[''"]?(?:api[_-]?key|password|secret|token)[''"]?\s*[:=]\s*(?:"[^"\r\n]{8,}"|''[^''\r\n]{8,}''|\S{8,}))|(?<![A-Za-z0-9_-])(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}|glpat-[A-Za-z0-9_-]{20,}|npm_[A-Za-z0-9]{20,}|hf_[A-Za-z0-9]{20,}|(?:AKIA|ASIA)[A-Z0-9]{16}|xox[baprs]-[A-Za-z0-9-]{10,}|(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}|AIza[0-9A-Za-z_-]{35}|SG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}))'
    if ($Text -match $pattern) {
        throw 'KB2_POSSIBLE_SECRET'
    }
}

function ConvertFrom-KbHtmlText {
    param([Parameter(Mandatory)][string]$Html)

    $cleaned = [regex]::Replace($Html, '(?is)<script\b[^>]*>.*?</script>', "`n")
    $cleaned = [regex]::Replace($cleaned, '(?is)<style\b[^>]*>.*?</style>', "`n")
    $cleaned = [regex]::Replace($cleaned, '(?is)<!--.*?-->', '')
    $cleaned = [regex]::Replace($cleaned, '(?is)<(br|p|div|li|h[1-6]|tr)\b[^>]*>', "`n")
    $cleaned = [regex]::Replace($cleaned, '(?is)<[^>]+>', ' ')
    $cleaned = [System.Net.WebUtility]::HtmlDecode($cleaned)
    return $cleaned
}

function Extract-KbDocxText {
    param([Parameter(Mandatory)][byte[]]$RawBytes)

    $ms = [IO.MemoryStream]::new($RawBytes, $false)
    $zip = $null
    try {
        try {
            $zip = [IO.Compression.ZipArchive]::new($ms, [IO.Compression.ZipArchiveMode]::Read, $false)
        } catch {
            throw 'KB_INGEST_DOCX_INVALID'
        }
        if ($zip.Entries.Count -gt $script:KbIngestMaxZipEntries) {
            throw 'KB_INGEST_ZIP_BOMB'
        }
        $declaredTotal = 0L
        $docEntry = $null
        foreach ($entry in $zip.Entries) {
            $entryName = [string]$entry.FullName
            if ([string]::IsNullOrWhiteSpace($entryName)) { continue }
            if ($entryName -match '(^|[\\/])\.\.([\\/]|$)' -or $entryName -match '^[\\/]' -or $entryName -match '^[A-Za-z]:' -or $entryName.Contains(':')) {
                throw 'KB_INGEST_ZIP_UNSAFE'
            }
            $declaredTotal += [long]$entry.Length
            if ($declaredTotal -gt $script:KbIngestMaxZipUncompressedBytes) {
                throw 'KB_INGEST_ZIP_BOMB'
            }
            if ($entryName -ieq 'word/document.xml') {
                $docEntry = $entry
            }
        }
        if ($null -eq $docEntry) {
            throw 'KB_INGEST_DOCX_INVALID'
        }

        $entryStream = $docEntry.Open()
        $entryMem = [IO.MemoryStream]::new()
        try {
            $buf = [byte[]]::new(65536)
            $actualRead = 0L
            while (($n = $entryStream.Read($buf, 0, $buf.Length)) -gt 0) {
                $actualRead += $n
                if ($actualRead -gt $script:KbIngestMaxZipUncompressedBytes) {
                    throw 'KB_INGEST_ZIP_BOMB'
                }
                $entryMem.Write($buf, 0, $n)
            }
            $entryMem.Position = 0
            $xmlSettings = [System.Xml.XmlReaderSettings]::new()
            $xmlSettings.DtdProcessing = [System.Xml.DtdProcessing]::Prohibit
            $xmlSettings.XmlResolver = $null
            $xmlSettings.MaxCharactersFromEntities = 1024
            $xmlSettings.MaxCharactersInDocument = 10000000

            $sb = [Text.StringBuilder]::new()
            $inTextNode = $false
            $reader = $null
            try {
                $reader = [System.Xml.XmlReader]::Create($entryMem, $xmlSettings)
                while ($reader.Read()) {
                    if ($reader.NodeType -eq [System.Xml.XmlNodeType]::Element) {
                        if ($reader.LocalName -ceq 't' -and -not $reader.IsEmptyElement) {
                            $inTextNode = $true
                        } elseif ($reader.LocalName -ceq 'p' -and $sb.Length -gt 0 -and $sb[$sb.Length - 1] -ne "`n") {
                            [void]$sb.Append("`n")
                        }
                    } elseif ($reader.NodeType -eq [System.Xml.XmlNodeType]::EndElement) {
                        if ($reader.LocalName -ceq 't') {
                            $inTextNode = $false
                        } elseif ($reader.LocalName -ceq 'p' -and $sb.Length -gt 0 -and $sb[$sb.Length - 1] -ne "`n") {
                            [void]$sb.Append("`n")
                        }
                    } elseif ($inTextNode -and ($reader.NodeType -eq [System.Xml.XmlNodeType]::Text -or $reader.NodeType -eq [System.Xml.XmlNodeType]::SignificantWhitespace -or $reader.NodeType -eq [System.Xml.XmlNodeType]::Whitespace)) {
                        [void]$sb.Append($reader.Value)
                    }
                }
            } catch [System.Xml.XmlException] {
                $msg = [string]$_.Exception.Message
                if ($msg -match '(?i)DTD|entity') {
                    throw 'KB_INGEST_XML_UNSAFE'
                }
                throw 'KB_INGEST_DOCX_INVALID'
            } finally {
                if ($null -ne $reader) { $reader.Dispose() }
            }
            return $sb.ToString()
        } finally {
            $entryMem.Dispose()
            $entryStream.Dispose()
        }
    } finally {
        if ($null -ne $zip) { $zip.Dispose() }
        $ms.Dispose()
    }
}

function Unescape-KbPdfLiteral {
    param([Parameter(Mandatory)][string]$RawLiteral)

    $sb = [Text.StringBuilder]::new($RawLiteral.Length)
    $i = 0
    while ($i -lt $RawLiteral.Length) {
        $ch = $RawLiteral[$i]
        if ($ch -eq '\' -and ($i + 1) -lt $RawLiteral.Length) {
            $next = $RawLiteral[$i + 1]
            switch ($next) {
                'n' { [void]$sb.Append("`n"); $i += 2 }
                'r' { [void]$sb.Append("`r"); $i += 2 }
                't' { [void]$sb.Append("`t"); $i += 2 }
                'b' { $i += 2 }
                'f' { [void]$sb.Append(' '); $i += 2 }
                '(' { [void]$sb.Append('('); $i += 2 }
                ')' { [void]$sb.Append(')'); $i += 2 }
                '\' { [void]$sb.Append('\'); $i += 2 }
                default { [void]$sb.Append($next); $i += 2 }
            }
        } else {
            [void]$sb.Append($ch)
            $i++
        }
    }
    return $sb.ToString()
}

function Expand-KbPdfNameEscapes {
    param([Parameter(Mandatory)][string]$PdfText)

    return [regex]::Replace($PdfText, '/[A-Za-z0-9_.+#-]+', {
        param($nameMatch)
        return [regex]::Replace($nameMatch.Value, '#([0-9A-Fa-f]{2})', {
            param($hexMatch)
            $code = [Convert]::ToInt32($hexMatch.Groups[1].Value, 16)
            return [string][char]$code
        })
    })
}

function Extract-KbPdfText {
    param([Parameter(Mandatory)][byte[]]$RawBytes)

    $latin1 = [Text.Encoding]::GetEncoding(28591)
    $rawAscii = $latin1.GetString($RawBytes)
    if (-not $rawAscii.StartsWith('%PDF-')) {
        throw 'KB_INGEST_PDF_INVALID'
    }
    $activeContentPattern = '/(?:JavaScript|JS|OpenAction|AA|Launch|RichMedia|EmbeddedFile|XFA|AcroForm|URI|SubmitForm|ImportData)(?=[^A-Za-z0-9]|$)'
    $decodedAscii = Expand-KbPdfNameEscapes -PdfText $rawAscii
    if ($decodedAscii -cmatch $activeContentPattern) {
        throw 'KB_INGEST_PDF_ACTIVE_CONTENT'
    }
    $text = [Text.StringBuilder]::new()
    $offset = 0
    $total = 0L
    foreach ($sm in [regex]::Matches($rawAscii, '\bstream[ \t]*(?:\r?\n|\r)')) {
        if ($sm.Index -lt $offset) { continue }
        $header = $rawAscii.Substring($offset, $sm.Index - $offset)
        $start = $sm.Index + $sm.Length
        $end = $rawAscii.IndexOf('endstream', $start, [StringComparison]::Ordinal)
        if ($end -lt 0) { throw 'KB_INGEST_PDF_INVALID' }
        $offset = $end + 9
        [void]$text.AppendLine($header)
        if ([string]::IsNullOrWhiteSpace($header)) { throw 'KB_INGEST_PDF_INVALID' }
        $dict = Expand-KbPdfNameEscapes -PdfText $header
        $filters = [regex]::Matches($dict, '/Filter\b')
        if ($filters.Count -eq 0) {
            [void]$text.AppendLine($rawAscii.Substring($start, $end - $start))
            continue
        }
        # Only one direct Flate filter is supported. Reject chains and indirect filters.
        if ($filters.Count -ne 1 -or $dict -cnotmatch '/Filter\s*(?:/(?:FlateDecode|Fl)(?=[\s/>])|\[\s*/(?:FlateDecode|Fl)\s*\])' -or
            $dict -cmatch '/DecodeParms\b') {
            throw 'KB_INGEST_PDF_INVALID'
        }
        $streamEnd = $end
        if ($dict -cmatch '/Length\s+(\d+)\b(?!\s+\d+\s+R\b)') {
            $declaredLen = [int]$Matches[1]
            if ($declaredLen -gt 0 -and ($start + $declaredLen) -le $RawBytes.Length) {
                $afterDecl = $rawAscii.Substring($start + $declaredLen)
                if ($afterDecl -cmatch '^\s*endstream\b') {
                    $streamEnd = $start + $declaredLen
                    $offset = $start + $declaredLen + $Matches[0].Length
                }
            }
        }
        # Include the terminator so truncated zlib data cannot silently end at EOF.
        $inMem = [IO.MemoryStream]::new($RawBytes, $start, [Math]::Min($RawBytes.Length, [Math]::Max($streamEnd + 9, $offset)) - $start, $false)
        $outMem = [IO.MemoryStream]::new()
        $zlib = $null
        try {
            $zlib = [IO.Compression.ZLibStream]::new($inMem, [IO.Compression.CompressionMode]::Decompress, $true)
            $buf = [byte[]]::new(65536)
            while (($n = $zlib.Read($buf, 0, $buf.Length)) -gt 0) {
                $total += $n
                if ($total -gt $script:KbIngestMaxFileBytes) { throw 'KB_INGEST_ZIP_BOMB' }
                $outMem.Write($buf, 0, $n)
            }
            $payload = $latin1.GetString($outMem.ToArray())
            if ($payload.Length -gt 0 -and (Expand-KbPdfNameEscapes -PdfText $payload) -cmatch $activeContentPattern) {
                throw 'KB_INGEST_PDF_ACTIVE_CONTENT'
            }
            [void]$text.AppendLine($payload)
        } catch [IO.InvalidDataException] {
            throw 'KB_INGEST_PDF_INVALID'
        } finally {
            if ($null -ne $zlib) { $zlib.Dispose() }
            $outMem.Dispose()
            $inMem.Dispose()
        }
    }
    [void]$text.Append($rawAscii.Substring($offset))
    $rawAscii = $text.ToString()
    $chunks = [Collections.Generic.List[string]]::new()
    $tjMatches = [regex]::Matches($rawAscii, '\(((?:\\.|[^\\()])*)\)\s*Tj\b')
    foreach ($m in $tjMatches) {
        $val = (Unescape-KbPdfLiteral $m.Groups[1].Value).Trim()
        if (-not [string]::IsNullOrWhiteSpace($val)) { [void]$chunks.Add($val) }
    }
    $tjArrayMatches = [regex]::Matches($rawAscii, '\[([^\]]*)\]\s*TJ\b')
    foreach ($am in $tjArrayMatches) {
        $inner = $am.Groups[1].Value
        $lineParts = [Collections.Generic.List[string]]::new()
        foreach ($lm in [regex]::Matches($inner, '\(((?:\\.|[^\\()])*)\)')) {
            $part = Unescape-KbPdfLiteral $lm.Groups[1].Value
            if ($part -ne '') { [void]$lineParts.Add($part) }
        }
        $joined = ($lineParts -join '').Trim()
        if (-not [string]::IsNullOrWhiteSpace($joined)) { [void]$chunks.Add($joined) }
    }

    $combined = ($chunks -join "`n").Trim()
    if ([string]::IsNullOrWhiteSpace($combined)) {
        throw 'KB_INGEST_PDF_NO_EXTRACTABLE_TEXT'
    }
    return $combined
}

function Invoke-KbSafeIngest {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ProjectRoot,
        [Parameter(Mandatory)][string]$Path,
        [string]$Title = '',
        [string]$Scope = 'project',
        [string]$Author = 'studio-ingest',
        [string]$Runtime = 'df-cli',
        [switch]$DryRun,
        [Alias('retain_cron')][switch]$RetainCron,
        [string]$CallerRole = ''
    )

    $cronEnvFlag = $false
    foreach ($envKey in @('DF_CRON_CONTEXT', 'KB_CRON_CONTEXT', 'RETAIN_CRON')) {
        $val = [Environment]::GetEnvironmentVariable($envKey)
        if (-not [string]::IsNullOrWhiteSpace($val) -and $val.Trim() -imatch '^(1|true|yes)$') {
            $cronEnvFlag = $true
            break
        }
    }
    if ($RetainCron -or $cronEnvFlag -or
        $CallerRole -match '(?i)(?:^|[:_-])(cron|scheduler)(?:$|[:_-])' -or
        $Runtime -match '(?i)(?:^|[:_-])(cron|scheduler)(?:$|[:_-])') {
        throw 'KB_INGEST_CRON_FORBIDDEN'
    }

    $projFull = Assert-KbLocalPath -Path $ProjectRoot -MustExist $true
    $fileFull = Assert-KbLocalPath -Path $Path -MustExist $true
    if (-not [IO.File]::Exists($fileFull)) {
        throw 'KB_INGEST_FILE_NOT_FOUND'
    }

    $fi = [IO.FileInfo]::new($fileFull)
    if ($fi.Length -le 0) {
        throw 'KB_INGEST_EMPTY_CONTENT'
    }
    if ($fi.Length -gt $script:KbIngestMaxFileBytes) {
        throw 'KB_INGEST_FILE_TOO_LARGE'
    }

    $ext = $fi.Extension.ToLowerInvariant()
    $caps = Get-KbIngestCapabilities
    if (($ext -in $caps.tiers.C) -or ($ext -in $caps.tiers.D)) {
        throw "KB_INGEST_UNSUPPORTED_FORMAT:$ext"
    }

    $rawBytes = [IO.File]::ReadAllBytes($fileFull)
    $sha256 = [BitConverter]::ToString([Security.Cryptography.SHA256]::HashData($rawBytes)).Replace('-', '').ToLowerInvariant()

    $tier = ''
    $rawExtracted = ''
    if ($ext -in $caps.tiers.A) {
        $tier = 'A'
        try {
            $rawExtracted = $script:KbIngestUtf8Strict.GetString($rawBytes).TrimStart([char]0xFEFF)
        } catch {
            if ($_.Exception -is [Text.DecoderFallbackException] -or $_.Exception.InnerException -is [Text.DecoderFallbackException]) {
                throw "KB_INGEST_INVALID_UTF8:$($ext)"
            }
            throw
        }
        if ($ext -in @('.html', '.htm')) {
            $rawExtracted = ConvertFrom-KbHtmlText -Html $rawExtracted
        }
    } elseif ($ext -ceq '.docx') {
        $tier = 'B'
        $rawExtracted = Extract-KbDocxText -RawBytes $rawBytes
    } elseif ($ext -ceq '.pdf') {
        $tier = 'B'
        $rawExtracted = Extract-KbPdfText -RawBytes $rawBytes
    } else {
        $fmtTag = if ([string]::IsNullOrWhiteSpace($ext)) { 'none' } else { $ext }
        throw "KB_INGEST_UNSUPPORTED_FORMAT:$fmtTag"
    }

    $normalized = ($rawExtracted -replace "`r`n", "`n") -replace "`r", "`n"
    $normalized = [regex]::Replace($normalized, '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F\u202A-\u202E\u2066-\u2069]', '')
    $normalized = [regex]::Replace($normalized, "`n{3,}", "`n`n").Trim()
    if ([string]::IsNullOrWhiteSpace($normalized)) {
        throw 'KB_INGEST_EMPTY_CONTENT'
    }

    Assert-KbIngestNoSecret -Text $normalized

    if ($normalized.Length -gt $script:KbIngestMaxExtractedChars) {
        $normalized = $normalized.Substring(0, $script:KbIngestMaxExtractedChars).TrimEnd()
    }

    $resolvedTitle = if ([string]::IsNullOrWhiteSpace($Title)) {
        $stem = [IO.Path]::GetFileNameWithoutExtension($fi.Name)
        if ([string]::IsNullOrWhiteSpace($stem)) { $fi.Name } else { $stem }
    } else {
        $Title.Trim()
    }
    $resolvedTitle = [regex]::Replace($resolvedTitle, '[\x00-\x1F\x7F\u202A-\u202E\u2066-\u2069]', ' ').Trim()
    if ($resolvedTitle.Length -gt 280) { $resolvedTitle = $resolvedTitle.Substring(0, 280).Trim() }

    $sourceTag = "ingest:$($fi.Name)#sha256:$($sha256.Substring(0, 16))"

    if ($DryRun) {
        return [ordered]@{
            schemaVersion = 1
            command       = 'ingest'
            status        = 'dry-run'
            tier          = $tier
            extension     = $ext
            sha256        = $sha256
            byteLength    = [long]$fi.Length
            charCount     = $normalized.Length
            title         = $resolvedTitle
            source        = $sourceTag
            draftId       = $null
            draftPath     = $null
        }
    }

    $captured = Invoke-KbCaptureDraft `
        -ProjectRoot $projFull `
        -Title $resolvedTitle `
        -Text $normalized `
        -Source $sourceTag `
        -Scope $Scope `
        -Author $Author `
        -Runtime $Runtime

    return [ordered]@{
        schemaVersion = 1
        command       = 'ingest'
        status        = [string]$captured.result.status
        tier          = $tier
        extension     = $ext
        sha256        = $sha256
        byteLength    = [long]$fi.Length
        charCount     = $normalized.Length
        title         = $resolvedTitle
        source        = $sourceTag
        draftId       = [string]$captured.result.id
        draftPath     = [string]$captured.result.file
    }
}

Export-ModuleMember -Function Get-KbIngestCapabilities, Invoke-KbSafeIngest
