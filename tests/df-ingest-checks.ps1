#Requires -Version 7.6
param(
    [string]$V2Root = (Split-Path -Parent $PSScriptRoot)
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Assert-IngestCheck {
    param([bool]$Condition, [string]$Message)
    if (-not $Condition) { throw "ASSERTION_FAILED: $Message" }
    Write-Output "PASS: $Message"
}

$utf8 = [Text.UTF8Encoding]::new($false, $false)
Import-Module (Join-Path $V2Root 'scripts/lib/KbIngest.psm1') -Global -Force
Import-Module (Join-Path $V2Root 'scripts/lib/DfMcp.psm1') -Global -Force

Add-Type -AssemblyName System.IO.Compression

$fixtureRoot = Join-Path ([IO.Path]::GetTempPath()) ("df-ingest-" + [guid]::NewGuid().ToString('N'))
$projRoot = Join-Path $fixtureRoot 'proj'
$samplesDir = Join-Path $fixtureRoot 'samples'
[void][IO.Directory]::CreateDirectory((Join-Path $projRoot 'knowledge/records'))
[void][IO.Directory]::CreateDirectory($samplesDir)

try {
    $projUuid = '11111111-2222-4333-8444-555555555555'
    $cat = [ordered]@{
        schemaVersion = 1
        projectId     = $projUuid
        records       = @()
    }
    [IO.File]::WriteAllText((Join-Path $projRoot 'knowledge/catalog.json'), (($cat | ConvertTo-Json -Depth 6) -replace "`r`n", "`n") + "`n", $utf8)

    foreach ($cronArgs in @(@{retain_cron = $true}, @{CallerRole = 'role:cron'}, @{Runtime = 'background-cron'})) {
        $cronDenied = $false
        try {
            $null = Invoke-KbSafeIngest -ProjectRoot $projRoot -Path 'missing.md' @cronArgs
        } catch { $cronDenied = $_.Exception.Message -ceq 'KB_INGEST_CRON_FORBIDDEN' }
        Assert-IngestCheck $cronDenied 'Ingest denies cron before reading input'
    }

    # 1. Capabilities matrix check
    $caps = Get-KbIngestCapabilities
    Assert-IngestCheck ($caps.offlineOnly -and $caps.tiers.A.Count -ge 20 -and $caps.tiers.B.Count -eq 2 -and $caps.tiers.C.Count -ge 5 -and $caps.tiers.D.Count -ge 10) 'Get-KbIngestCapabilities returns Tier A/B/C/D and offlineOnly=true'

    # 2. Tier A Markdown & HTML stripping + zero host paths
    $mdPath = Join-Path $samplesDir 'architecture-note.md'
    [IO.File]::WriteAllText($mdPath, "# Clean Studio Pattern`nUse deterministic builds and strict worktrees.`n", $utf8)
    $mdOut = Invoke-KbSafeIngest -ProjectRoot $projRoot -Path $mdPath
    Assert-IngestCheck ($mdOut.status -ceq 'draft' -and $mdOut.tier -ceq 'A' -and -not [string]::IsNullOrWhiteSpace($mdOut.draftId) -and $mdOut.source -notmatch '[A-Za-z]:[\\/]') 'Tier A Markdown ingest creates KB2 draft without host paths'

    $htmlPath = Join-Path $samplesDir 'page.html'
    $htmlRaw = "<html><head><style>body{color:red}</style><script>alert(1)</script></head><body><h1>Safe Heading</h1><p>Useful &amp; Clean Content</p></body></html>`n"
    [IO.File]::WriteAllText($htmlPath, $htmlRaw, $utf8)
    $htmlOut = Invoke-KbSafeIngest -ProjectRoot $projRoot -Path $htmlPath
    $htmlDraft = [IO.File]::ReadAllText((Join-Path $projRoot $htmlOut.draftPath), $utf8) | ConvertFrom-Json
    Assert-IngestCheck ($htmlDraft.text.Contains('Safe Heading') -and $htmlDraft.text.Contains('Useful & Clean Content') -and -not $htmlDraft.text.Contains('alert(1)') -and -not $htmlDraft.text.Contains('color:red')) 'Tier A HTML ingest strips script/style tags cleanly'

    # 3. Secret refusal (including tail past 60,000 char truncation boundary) & safe slug allowance
    $secretPath = Join-Path $samplesDir 'leak.txt'
    $fakeToken = 'ghp_' + ('A' * 24)
    [IO.File]::WriteAllText($secretPath, "token=$fakeToken`n", $utf8)
    $secBlocked = $false
    try { $null = Invoke-KbSafeIngest -ProjectRoot $projRoot -Path $secretPath } catch { $secBlocked = ($_.Exception.Message -ceq 'KB2_POSSIBLE_SECRET') }
    Assert-IngestCheck $secBlocked 'Tier A secret content fails closed with KB2_POSSIBLE_SECRET'

    $longSecretPath = Join-Path $samplesDir 'long-leak.txt'
    $tailSecret = 'sk' + '-proj-' + ('Z' * 30)
    [IO.File]::WriteAllText($longSecretPath, (('x' * 60500) + "`n" + $tailSecret + "`n"), $utf8)
    $longSecBlocked = $false
    try { $null = Invoke-KbSafeIngest -ProjectRoot $projRoot -Path $longSecretPath } catch { $longSecBlocked = ($_.Exception.Message -ceq 'KB2_POSSIBLE_SECRET') }
    Assert-IngestCheck $longSecBlocked 'Tier A secret past 60k char truncation fails closed before substring cut'

    $safeSlugPath = Join-Path $samplesDir 'safe-slugs.md'
    [IO.File]::WriteAllText($safeSlugPath, "# Task Notes`ntask-worktree-recovery-example risk-assessment-documentation`n", $utf8)
    $safeSlugOut = Invoke-KbSafeIngest -ProjectRoot $projRoot -Path $safeSlugPath -DryRun
    Assert-IngestCheck ($safeSlugOut.status -ceq 'dry-run') 'Benign hyphenated slugs containing task-/risk- are not flagged as secrets'

    # 4. Tier B DOCX clean + XXE fail-closed + ZipSlip fail-closed
    $cleanDocx = Join-Path $samplesDir 'clean.docx'
    $fs = [IO.File]::Open($cleanDocx, [IO.FileMode]::Create, [IO.FileAccess]::Write)
    try {
        $zip = [IO.Compression.ZipArchive]::new($fs, [IO.Compression.ZipArchiveMode]::Create, $true)
        $entry = $zip.CreateEntry('word/document.xml')
        $w = [IO.StreamWriter]::new($entry.Open(), $utf8)
        $w.Write('<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Hello OOXML Studio</w:t></w:r></w:p></w:body></w:document>')
        $w.Dispose()
        $zip.Dispose()
    } finally { $fs.Dispose() }
    $docxOut = Invoke-KbSafeIngest -ProjectRoot $projRoot -Path $cleanDocx
    $docxDraft = [IO.File]::ReadAllText((Join-Path $projRoot $docxOut.draftPath), $utf8) | ConvertFrom-Json
    Assert-IngestCheck ($docxOut.tier -ceq 'B' -and $docxDraft.text.Contains('Hello OOXML Studio')) 'Tier B clean DOCX extracts paragraph text cleanly'

    $xxeDocx = Join-Path $samplesDir 'xxe.docx'
    $fs = [IO.File]::Open($xxeDocx, [IO.FileMode]::Create, [IO.FileAccess]::Write)
    try {
        $zip = [IO.Compression.ZipArchive]::new($fs, [IO.Compression.ZipArchiveMode]::Create, $true)
        $entry = $zip.CreateEntry('word/document.xml')
        $w = [IO.StreamWriter]::new($entry.Open(), $utf8)
        $w.Write('<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY x "bad">]><w:document><w:body><w:p><w:t>&x;</w:t></w:p></w:body></w:document>')
        $w.Dispose()
        $zip.Dispose()
    } finally { $fs.Dispose() }
    $xxeBlocked = $false
    try { $null = Invoke-KbSafeIngest -ProjectRoot $projRoot -Path $xxeDocx } catch { $xxeBlocked = ($_.Exception.Message -ceq 'KB_INGEST_XML_UNSAFE') }
    Assert-IngestCheck $xxeBlocked 'Tier B DOCX with DTD/XXE fails closed with KB_INGEST_XML_UNSAFE'

    $slipDocx = Join-Path $samplesDir 'slip.docx'
    $fs = [IO.File]::Open($slipDocx, [IO.FileMode]::Create, [IO.FileAccess]::Write)
    try {
        $zip = [IO.Compression.ZipArchive]::new($fs, [IO.Compression.ZipArchiveMode]::Create, $true)
        $e1 = $zip.CreateEntry('../evil.txt')
        $w1 = [IO.StreamWriter]::new($e1.Open(), $utf8); $w1.Write('bad'); $w1.Dispose()
        $e2 = $zip.CreateEntry('word/document.xml')
        $w2 = [IO.StreamWriter]::new($e2.Open(), $utf8); $w2.Write('<w:document><w:body><w:p><w:t>ok</w:t></w:p></w:body></w:document>'); $w2.Dispose()
        $zip.Dispose()
    } finally { $fs.Dispose() }
    $slipBlocked = $false
    try { $null = Invoke-KbSafeIngest -ProjectRoot $projRoot -Path $slipDocx } catch { $slipBlocked = ($_.Exception.Message -ceq 'KB_INGEST_ZIP_UNSAFE') }
    Assert-IngestCheck $slipBlocked 'Tier B DOCX with zip-slip entry fails closed with KB_INGEST_ZIP_UNSAFE'

    # 5. Tier B PDF clean + active-content fail-closed
    $cleanPdf = Join-Path $samplesDir 'clean.pdf'
    [IO.File]::WriteAllText($cleanPdf, "%PDF-1.4`n1 0 obj <<>> endobj`nBT (Clean PDF Architecture Guide) Tj ET`n%%EOF`n", $utf8)
    $pdfOut = Invoke-KbSafeIngest -ProjectRoot $projRoot -Path $cleanPdf -DryRun
    Assert-IngestCheck ($pdfOut.status -ceq 'dry-run' -and $pdfOut.tier -ceq 'B' -and $pdfOut.charCount -ge 20) 'Tier B clean PDF extracts text in DryRun cleanly'

    $jsPdf = Join-Path $samplesDir 'active.pdf'
    [IO.File]::WriteAllText($jsPdf, "%PDF-1.4`n1 0 obj << /OpenAction 2 0 R /JS (app.alert(1)) >> endobj`nBT (Text) Tj ET`n%%EOF`n", $utf8)
    $pdfBlocked = $false
    try { $null = Invoke-KbSafeIngest -ProjectRoot $projRoot -Path $jsPdf } catch { $pdfBlocked = ($_.Exception.Message -ceq 'KB_INGEST_PDF_ACTIVE_CONTENT') }
    Assert-IngestCheck $pdfBlocked 'Tier B PDF with OpenAction/JS fails closed with KB_INGEST_PDF_ACTIVE_CONTENT'

    $hexPdf = Join-Path $samplesDir 'hex-active.pdf'
    [IO.File]::WriteAllText($hexPdf, "%PDF-1.4`n1 0 obj << /Open#41ction 2 0 R /#4A#53 (app.alert(1)) >> endobj`nBT (Text) Tj ET`n%%EOF`n", $utf8)
    $hexBlocked = $false
    try { $null = Invoke-KbSafeIngest -ProjectRoot $projRoot -Path $hexPdf } catch { $hexBlocked = ($_.Exception.Message -ceq 'KB_INGEST_PDF_ACTIVE_CONTENT') }
    Assert-IngestCheck $hexBlocked 'Tier B PDF with hex-escaped #XX active-content names fails closed'

    $flatePdf = Join-Path $samplesDir 'flate-active.pdf'
    $latin1 = [Text.Encoding]::GetEncoding(28591)
    $compressedMem = [IO.MemoryStream]::new()
    $zWriter = [IO.Compression.ZLibStream]::new($compressedMem, [IO.Compression.CompressionMode]::Compress, $true)
    $payloadBytes = $latin1.GetBytes('<< /JavaScript (app.alert(1)) >>')
    $zWriter.Write($payloadBytes, 0, $payloadBytes.Length)
    $zWriter.Dispose()
    $compressedLatin1 = $latin1.GetString($compressedMem.ToArray())
    $compressedMem.Dispose()
    [IO.File]::WriteAllText($flatePdf, ("%PDF-1.4`n1 0 obj << /Filter /FlateDecode /Length 40 >>`nstream`n" + $compressedLatin1 + "`nendstream`nendobj`nBT (Text) Tj ET`n%%EOF`n"), $latin1)
    $flateBlocked = $false
    try { $null = Invoke-KbSafeIngest -ProjectRoot $projRoot -Path $flatePdf } catch { $flateBlocked = ($_.Exception.Message -ceq 'KB_INGEST_PDF_ACTIVE_CONTENT') }
    Assert-IngestCheck $flateBlocked 'Tier B PDF with FlateDecode-compressed active content fails closed'

    # 6. Tier C & Tier D fail-closed
    foreach ($pair in @(
        @('img.png', 'pngbytes', 'KB_INGEST_UNSUPPORTED_FORMAT:.png'),
        @('vid.mp4', 'mp4bytes', 'KB_INGEST_UNSUPPORTED_FORMAT:.mp4')
    )) {
        $p = Join-Path $samplesDir $pair[0]
        [IO.File]::WriteAllText($p, $pair[1], $utf8)
        $blocked = $false
        try { $null = Invoke-KbSafeIngest -ProjectRoot $projRoot -Path $p } catch { $blocked = ($_.Exception.Message -ceq $pair[2]) }
        Assert-IngestCheck $blocked "Unsupported Tier C/D file $($pair[0]) fails closed with $($pair[2])"
    }

    # 7. CLI & MCP #20 verification
    $dfScript = Join-Path $V2Root 'scripts/df.ps1'
    $capJson = (& pwsh -NoLogo -NoProfile -NonInteractive -File $dfScript kb capabilities -Json) | Out-String | ConvertFrom-Json
    Assert-IngestCheck ($capJson.offlineOnly -and $capJson.tiers.B -contains '.docx' -and $capJson.tiers.B -contains '.pdf') 'df kb capabilities -Json returns supported tiers'

    $dryCli = (& pwsh -NoLogo -NoProfile -NonInteractive -File $dfScript kb ingest -ProjectRoot $projRoot -Path $mdPath -DryRun -Json) | Out-String | ConvertFrom-Json
    Assert-IngestCheck ($dryCli.status -ceq 'dry-run' -and $dryCli.tier -ceq 'A') 'df kb ingest -DryRun -Json works via CLI'

    $sgCli = (& pwsh -NoLogo -NoProfile -NonInteractive -File $dfScript pr safeguards -ProjectRoot $V2Root -Json) | Out-String
    $sgObj = $sgCli | ConvertFrom-Json
    Assert-IngestCheck ($sgObj.command -ceq 'pr safeguards' -and $sgObj.mergeSafeguards.pushSizeGateWired -and $sgObj.mergeSafeguards.policyLockIntact -and ($sgCli -notmatch '[A-Za-z0-9._%+-]+@(?!users\.noreply\.github\.com)[A-Za-z0-9.-]+\.[A-Za-z]{2,}')) 'df pr safeguards -Json verifies safeguards without leaking personal emails'

    $mcpCtx = @{ ProjectRoot = $V2Root; IndexPath = (Join-Path $fixtureRoot 'mcp.sqlite'); AuditLogPath = (Join-Path $fixtureRoot 'audit.jsonl') }
    $mcpRaw = Invoke-McpRequest -RequestJson '{"jsonrpc":"2.0","id":20,"method":"tools/call","params":{"name":"kb_ingest_capabilities","arguments":{}}}' -Context $mcpCtx | ConvertFrom-Json
    $mcpCaps = $mcpRaw.result.content[0].text | ConvertFrom-Json
    Assert-IngestCheck ((-not $mcpRaw.result.isError) -and $mcpCaps.offlineOnly -and $mcpCaps.policy.xxeProtection -and $mcpCaps.policy.pdfActiveContentRefusal) 'MCP tool kb_ingest_capabilities (#20) returns ingest policy cleanly'
    # T-504 (KMI-001): quoted JSON/YAML secret keys detected without api_key_name false positive
    $mod = Get-Module KbIngest
    $fakeVal = ('AbCdEf' + '1234567890')
    $jsonSecret = '{"api_key": "' + $fakeVal + '"}'
    $pwSecret = '{"password": "' + $fakeVal + '"}'
    $secSecret = '{"secret": "' + $fakeVal + '"}'
    $tokSecret = '{`"token`": `"' + $fakeVal + '`"}' -replace '`', ''
    $spacedPwSecret = '{"password":"abc def ghi jkl"}'
    foreach ($case in @($jsonSecret, $pwSecret, $secSecret, $tokSecret, $spacedPwSecret, "token: $fakeVal")) {
        $caught = $false
        try { & $mod { param($t) Assert-KbIngestNoSecret -Text $t } $case } catch { $caught = ($_.Exception.Message -ceq 'KB2_POSSIBLE_SECRET') }
        Assert-IngestCheck $caught "Quoted/unquoted secret key blocked: $case"
    }
    $benignCaught = $false
    try { & $mod { Assert-KbIngestNoSecret -Text '{"api_key_name": "public"}' } } catch { $benignCaught = $true }
    Assert-IngestCheck (-not $benignCaught) 'Benign api_key_name: public is not flagged as secret'
    # T-517 (KMI-008): invalid UTF-8 / Windows-1251 bytes in Tier A fail closed instead of silent U+FFFD
    $badUtf8Path = Join-Path $fixtureRoot 'bad-win1251.txt'
    [IO.File]::WriteAllBytes($badUtf8Path, [byte[]](0xCF, 0xF0, 0xE8, 0xE2, 0xE5, 0xF2))
    $badUtf8Caught = $false
    try { Invoke-KbSafeIngest -ProjectRoot $projRoot -Path $badUtf8Path -Title 'BadEnc' -DryRun | Out-Null } catch { $badUtf8Caught = ($_.Exception.Message -like 'KB_INGEST_INVALID_UTF8*') }
    Assert-IngestCheck $badUtf8Caught 'T-517 KMI-008: invalid UTF-8 Tier A file fails closed with KB_INGEST_INVALID_UTF8'
} finally {
    if (Test-Path -LiteralPath $fixtureRoot) {
        [IO.Directory]::Delete($fixtureRoot, $true)
    }
}
