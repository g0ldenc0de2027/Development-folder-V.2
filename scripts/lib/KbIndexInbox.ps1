#Requires -Version 7.6
# Extracted from scripts/lib/KbIndex.psm1 (Wave 8 / T-431): inbox, bitemporal slice, OptMem tree, and freshness radar.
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
