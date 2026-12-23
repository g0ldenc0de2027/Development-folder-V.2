#Requires -Version 7.6
# Extracted from ProjectHandover.psm1 (Wave 9 / T-434): signed approvals, claims guard, smoke verify, 4-way split, decommissioning.
function Get-HandoverClaimField {
    param(
        [AllowNull()][object]$Item,
        [Parameter(Mandatory)][string[]]$Names
    )
    if ($null -eq $Item) { return $null }
    foreach ($n in $Names) {
        if ($Item -is [System.Collections.IDictionary]) {
            if ($Item.Contains($n) -and $null -ne $Item[$n]) { return $Item[$n] }
        } elseif ($Item.PSObject.Properties[$n] -and $null -ne $Item.PSObject.Properties[$n].Value) {
            return $Item.PSObject.Properties[$n].Value
        }
    }
    return $null
}

function Read-HandoverJsonObjectFile {
    param(
        [Parameter(Mandatory)][string]$Path,
        [Parameter(Mandatory)][string]$ErrorCode
    )
    $resolved = Assert-HandoverLocalPath -Path $Path -MustExist $true
    try {
        $raw = [IO.File]::ReadAllText($resolved, $script:HandoverUtf8)
        $doc = [System.Text.Json.JsonDocument]::Parse($raw)
        $doc.Dispose()
        $obj = $raw | ConvertFrom-Json -AsHashtable -DateKind String -NoEnumerate -ErrorAction Stop
        if ($obj -isnot [System.Collections.IDictionary]) { throw $ErrorCode }
        return $obj
    } catch {
        throw $ErrorCode
    }
}

function Resolve-HandoverTrustedApprovalKeys {
    param(
        [AllowNull()][System.Collections.IDictionary]$InlineKeys,
        [string]$KeysPath,
        [AllowNull()][System.Collections.IDictionary]$PolicyManifest
    )

    $merged = @{}
    if ($null -ne $PolicyManifest -and $PolicyManifest.Contains('trustedApprovalKeys') -and ($PolicyManifest['trustedApprovalKeys'] -is [System.Collections.IDictionary])) {
        foreach ($kv in $PolicyManifest['trustedApprovalKeys'].GetEnumerator()) {
            if ($kv.Key -is [string] -and $kv.Value -is [string] -and -not [string]::IsNullOrWhiteSpace($kv.Value)) {
                $merged[$kv.Key.Trim()] = $kv.Value
            }
        }
    }
    if (-not [string]::IsNullOrWhiteSpace($KeysPath)) {
        $fileObj = Read-HandoverJsonObjectFile -Path $KeysPath -ErrorCode 'CLAIMS_TRUSTED_KEYS_INVALID'
        $map = if ($fileObj.Contains('keys') -and ($fileObj['keys'] -is [System.Collections.IDictionary])) { $fileObj['keys'] } else { $fileObj }
        foreach ($kv in $map.GetEnumerator()) {
            if ($kv.Key -is [string] -and $kv.Value -is [string] -and -not [string]::IsNullOrWhiteSpace($kv.Value)) {
                $merged[$kv.Key.Trim()] = $kv.Value
            }
        }
    }
    if ($null -ne $InlineKeys) {
        foreach ($kv in $InlineKeys.GetEnumerator()) {
            if ($kv.Key -is [string] -and $kv.Value -is [string] -and -not [string]::IsNullOrWhiteSpace($kv.Value)) {
                $merged[$kv.Key.Trim()] = $kv.Value
            }
        }
    }
    return $merged
}

function Test-HandoverSignedGateApproval {
    param(
        [Parameter(Mandatory)][string]$ApprovalPath,
        [Parameter(Mandatory)][ValidateSet('G9', 'G10')][string]$ExpectedGate,
        [Parameter(Mandatory)][string]$ExpectedCommitSha,
        [Parameter(Mandatory)][string]$ExpectedArtifactSha256,
        [Parameter(Mandatory)][datetimeoffset]$AsOfUtc,
        [Parameter(Mandatory)][System.Collections.IDictionary]$TrustedKeys,
        [hashtable]$VerifiedActors = @{}
    )

    try {
        $obj = Read-HandoverJsonObjectFile -Path $ApprovalPath -ErrorCode "CLAIMS_${ExpectedGate}_SIGNATURE_INVALID"
    } catch {
        return $false
    }
    $payload = [ordered]@{}
    foreach ($field in @('gate', 'approvedBy', 'role', 'commitSha', 'artifactSha256', 'expiresAt')) {
        $v = Get-HandoverClaimField -Item $obj -Names @($field)
        if ($v -isnot [string] -or [string]::IsNullOrWhiteSpace($v)) { return $false }
        $payload[$field] = $v
    }
    $sigB64 = Get-HandoverClaimField -Item $obj -Names @('signatureBase64')
    if ($sigB64 -isnot [string] -or [string]::IsNullOrWhiteSpace($sigB64)) { return $false }

    $allowedRoles = if ($ExpectedGate -ceq 'G9') { @('owner', 'release-authority') } else { @('customer', 'client-approver') }
    $actor = $payload.approvedBy.Trim()
    if ($ExpectedGate -ceq 'G10' -and $actor -in @('owner', 'developer', $VerifiedActors['G9'])) { return $false }
    if ($payload.gate -cne $ExpectedGate -or
        $payload.role -cnotin $allowedRoles -or
        $payload.commitSha -cne $ExpectedCommitSha -or
        $payload.artifactSha256 -cne $ExpectedArtifactSha256 -or
        -not $TrustedKeys.Contains($payload.role)) {
        return $false
    }

    $expires = [datetimeoffset]::MinValue
    $culture = [Globalization.CultureInfo]::InvariantCulture
    if ($payload.expiresAt -cnotmatch '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?(?:Z|[+-]\d{2}:\d{2})$' -or
        -not [datetimeoffset]::TryParse($payload.expiresAt, $culture, [Globalization.DateTimeStyles]::None, [ref]$expires) -or
        $expires -le $AsOfUtc) {
        return $false
    }

    $ec = [Security.Cryptography.ECDsa]::Create()
    try {
        $ec.ImportFromPem([string]$TrustedKeys[$payload.role])
        $ecParams = $ec.ExportParameters($false)
        $oid = if ($null -ne $ecParams.Curve.Oid) { [string]$ecParams.Curve.Oid.Value } else { '' }
        if ($ec.KeySize -ne 256 -or $oid -cne '1.2.840.10045.3.1.7') { return $false }
        $sigBytes = [Convert]::FromBase64String($sigB64)
        $msgBytes = $script:HandoverUtf8.GetBytes(($payload | ConvertTo-Json -Compress))
        if (-not $ec.VerifyData($msgBytes, $sigBytes, [Security.Cryptography.HashAlgorithmName]::SHA256)) { return $false }
        if ($ExpectedGate -ceq 'G10') {
            foreach ($role in @('owner', 'developer', 'release-authority')) {
                if (-not $TrustedKeys.Contains($role)) { continue }
                $ec.ImportFromPem([string]$TrustedKeys[$role])
                if ($ec.VerifyData($msgBytes, $sigBytes, [Security.Cryptography.HashAlgorithmName]::SHA256)) { return $false }
            }
        }
        $VerifiedActors[$ExpectedGate] = $actor
        return $true
    } catch {
        return $false
    } finally {
        $ec.Dispose()
    }
}

function Test-DfDeliveryClaimsGuard {
    <#
    .SYNOPSIS
    Verifies delivery claims against exact commit and package digests, protected policy manifests, signed G9/G10 approvals, required checks, and artifact-bound waivers.
    .DESCRIPTION
    Strict and ClientContour require integer schemaVersion 2 and on-disk ArchivePath verification.
    PolicyManifestPath, G9ApprovalPath, and G10ApprovalPath bind claims to external protected artifacts rather than self-reported JSON booleans alone.
    #>
    [CmdletBinding()]
    param(
        [object]$SchemaVersion,
        [object]$ExpectedCommitSha,
        [object]$ReportedCommitSha,
        [object]$TestedPackageSha256,
        [object]$ArtifactPackageSha256,
        [string]$ArchivePath,
        [string]$PolicyManifestPath,
        [string]$G9ApprovalPath,
        [string]$G10ApprovalPath,
        [System.Collections.IDictionary]$TrustedApprovalKeys,
        [string]$TrustedApprovalKeysPath,
        [switch]$RequireSignedApprovals,
        [AllowEmptyCollection()][object[]]$RequiredCheckIds = @(),
        [AllowEmptyCollection()][object[]]$Checks = @(),
        [AllowEmptyCollection()][object[]]$OpenDefects = @(),
        [AllowEmptyCollection()][object[]]$Waivers = @(),
        [datetimeoffset]$AsOfUtc = [datetimeoffset]::UtcNow,
        [switch]$Strict,
        [switch]$ClientContour,
        [object]$G7Merged = $false,
        [object]$ReleaseAuthorizedG9 = $false,
        [object]$CustomerAcceptedG10 = $false
    )

    $findings = [Collections.Generic.List[object]]::new()
    function Add-ClaimError([string]$Code, [string]$Target, [string]$Message) {
        $findings.Add([ordered]@{ severity = 'ERROR'; code = $Code; target = $Target; message = $Message })
    }

    if (($Strict -or $ClientContour) -and
        (($SchemaVersion -isnot [int] -and $SchemaVersion -isnot [long]) -or $SchemaVersion -ne 2)) {
        Add-ClaimError 'CLAIMS_SCHEMA_VERSION' 'schemaVersion' 'Strict delivery claims require integer schemaVersion 2.'
    }

    $commitMatches = $ExpectedCommitSha -is [string] -and $ExpectedCommitSha -cmatch '\A[0-9a-f]{40}\z' -and
        $ReportedCommitSha -is [string] -and $ExpectedCommitSha -ceq $ReportedCommitSha
    if (-not $commitMatches) {
        Add-ClaimError 'CLAIMS_COMMIT_SHA_MISMATCH' 'commit_sha' 'Expected and reported commits must have the same 40-character lowercase hexadecimal SHA.'
    }
    if ($TestedPackageSha256 -isnot [string] -or $TestedPackageSha256 -cnotmatch '\A[0-9a-f]{64}\z' -or
        $ArtifactPackageSha256 -isnot [string] -or $TestedPackageSha256 -cne $ArtifactPackageSha256) {
        Add-ClaimError 'CLAIMS_PACKAGE_SHA_MISMATCH' 'archiveSha256' 'Tested and delivered packages must have the same 64-character lowercase hexadecimal SHA-256.'
    }

    $archiveChecked = $false
    $hasArchivePath = $PSBoundParameters.ContainsKey('ArchivePath') -and -not [string]::IsNullOrWhiteSpace($ArchivePath)
    if ($hasArchivePath) {
        try {
            $localArchive = Assert-HandoverLocalPath -Path $ArchivePath -MustExist $true
            $stream = [IO.File]::OpenRead($localArchive)
            try {
                $archiveDigest = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($stream)).ToLowerInvariant()
            } finally {
                $stream.Dispose()
            }
            if ($archiveDigest -cne $ArtifactPackageSha256) {
                Add-ClaimError 'CLAIMS_ARCHIVE_SHA_MISMATCH' 'archiveSha256' 'The archive on disk does not match the artifact package digest.'
            } else {
                $archiveChecked = $true
            }
        } catch {
            Add-ClaimError 'CLAIMS_ARCHIVE_UNREADABLE' 'archiveSha256' 'The archive could not be read for digest verification.'
        }
    } elseif ($Strict -or $ClientContour) {
        Add-ClaimError 'CLAIMS_ARCHIVE_PATH_REQUIRED' 'archivePath' 'Strict and ClientContour delivery claims require -ArchivePath to verify the on-disk archive digest.'
    }

    $policyObj = $null
    $policyBound = $false
    $policyRequiredCheckIds = [Collections.Generic.List[string]]::new()
    if (-not [string]::IsNullOrWhiteSpace($PolicyManifestPath)) {
        try {
            $policyObj = Read-HandoverJsonObjectFile -Path $PolicyManifestPath -ErrorCode 'CLAIMS_POLICY_MANIFEST_INVALID'
            $policyValid = $commitMatches
            if ($policyObj.Count -eq 0) {
                Add-ClaimError 'CLAIMS_POLICY_MANIFEST_EMPTY' 'policyManifestPath' 'Protected policy manifest cannot be an empty object {}.'
                $policyValid = $false
            }
            if ($policyObj.Contains('schemaVersion')) {
                $pVer = $policyObj['schemaVersion']
                if (($pVer -isnot [int] -and $pVer -isnot [long]) -or ($pVer -notin @(1, 2))) {
                    Add-ClaimError 'CLAIMS_POLICY_SCHEMA_VERSION_INVALID' 'schemaVersion' 'Protected policy manifest schemaVersion must be integer 1 or 2.'
                    $policyValid = $false
                }
            }
            if ($policyObj.Contains('expectedCommitSha') -and ($policyObj['expectedCommitSha'] -is [string]) -and -not [string]::IsNullOrWhiteSpace($policyObj['expectedCommitSha'])) {
                if ([string]$policyObj['expectedCommitSha'] -cne [string]$ExpectedCommitSha) {
                    $policyValid = $false
                    Add-ClaimError 'CLAIMS_POLICY_COMMIT_MISMATCH' 'expectedCommitSha' 'Expected commit SHA does not match the protected policy manifest.'
                }
            } elseif ($ClientContour) {
                $hasCommitExemption = $policyObj.Contains('allowUnpinnedCommitReason') -and
                    ($policyObj['allowUnpinnedCommitReason'] -is [string]) -and
                    -not [string]::IsNullOrWhiteSpace($policyObj['allowUnpinnedCommitReason'])
                if (-not $hasCommitExemption) {
                    Add-ClaimError 'CLAIMS_POLICY_COMMIT_REQUIRED' 'expectedCommitSha' 'ClientContour policy manifest must pin expectedCommitSha (or provide allowUnpinnedCommitReason).'
                    $policyValid = $false
                }
            }
            $hasEmptyCheckExemption = $policyObj.Contains('allowEmptyRequiredCheckIds') -and
                ($policyObj['allowEmptyRequiredCheckIds'] -is [bool]) -and
                $policyObj['allowEmptyRequiredCheckIds'] -and
                $policyObj.Contains('waiverReason') -and
                ($policyObj['waiverReason'] -is [string]) -and
                -not [string]::IsNullOrWhiteSpace($policyObj['waiverReason'])
            if ($policyObj.Contains('requiredCheckIds')) {
                if ($policyObj['requiredCheckIds'] -isnot [array] -or $policyObj['requiredCheckIds'].Count -eq 0) {
                    if (-not $hasEmptyCheckExemption) {
                        Add-ClaimError 'CLAIMS_POLICY_MANIFEST_INVALID' 'requiredCheckIds' 'Protected policy manifest must define a nonempty requiredCheckIds array.'
                        $policyValid = $false
                    }
                } else {
                    foreach ($pidItem in $policyObj['requiredCheckIds']) {
                        if ($pidItem -is [string] -and -not [string]::IsNullOrWhiteSpace($pidItem)) {
                            $policyRequiredCheckIds.Add($pidItem)
                        } else {
                            Add-ClaimError 'CLAIMS_POLICY_MANIFEST_INVALID' 'requiredCheckIds' 'Each requiredCheckId in the policy manifest must be a nonempty string.'
                            $policyValid = $false
                        }
                    }
                }
            } elseif (-not $hasEmptyCheckExemption) {
                Add-ClaimError 'CLAIMS_POLICY_REQUIRED_CHECKS_MISSING' 'requiredCheckIds' 'Protected policy manifest must define nonempty requiredCheckIds (or explicit allowEmptyRequiredCheckIds with waiverReason).'
                $policyValid = $false
            }
            if ($policyObj.Contains('requireSignedApprovals') -and ($policyObj['requireSignedApprovals'] -is [bool])) {
                if ($policyObj['requireSignedApprovals']) {
                    $RequireSignedApprovals = $true
                } elseif ($ClientContour) {
                    $hasSigExemption = $policyObj.Contains('signedApprovalExemptionReason') -and
                        ($policyObj['signedApprovalExemptionReason'] -is [string]) -and
                        -not [string]::IsNullOrWhiteSpace($policyObj['signedApprovalExemptionReason'])
                    if (-not $hasSigExemption) {
                        Add-ClaimError 'CLAIMS_POLICY_SIGNED_APPROVALS_REQUIRED' 'requireSignedApprovals' 'ClientContour policy cannot disable requireSignedApprovals without signedApprovalExemptionReason.'
                        $policyValid = $false
                    }
                }
            } elseif ($ClientContour) {
                $RequireSignedApprovals = $true
            }
            $policyBound = $policyValid
        } catch {
            Add-ClaimError 'CLAIMS_POLICY_MANIFEST_INVALID' 'policyManifestPath' 'Protected policy manifest could not be read or is invalid JSON.'
        }
    }

    $g7Confirmed = $G7Merged -is [bool] -and $G7Merged
    $g9Confirmed = $ReleaseAuthorizedG9 -is [bool] -and $ReleaseAuthorizedG9
    $g10Confirmed = $CustomerAcceptedG10 -is [bool] -and $CustomerAcceptedG10
    if (-not $g7Confirmed) {
        Add-ClaimError 'CLAIMS_G7_REQUIRED' 'G7' 'Delivery claims require explicit G7 merge completion.'
    }
    if (-not $g9Confirmed) {
        Add-ClaimError 'CLAIMS_G9_REQUIRED' 'G9' 'Delivery claims require explicit G9 release authorization.'
    }
    if ($CustomerAcceptedG10 -isnot [bool]) {
        Add-ClaimError 'CLAIMS_G10_INVALID' 'G10' 'Customer acceptance must be a boolean.'
    }
    if ($g10Confirmed -and -not $g9Confirmed) {
        Add-ClaimError 'CLAIMS_G10_WITHOUT_G9' 'G10' 'Gate G10 Customer Acceptance Act cannot be signed without prior G9 Release Authorization.'
    }
    if ($g10Confirmed -and -not $g7Confirmed) {
        Add-ClaimError 'CLAIMS_G10_WITHOUT_G7' 'G10' 'Gate G10 Customer Acceptance Act requires G7 Merge completion first.'
    }

    $trustedKeysMap = @{}
    $keysError = $false
    try {
        $trustedKeysMap = Resolve-HandoverTrustedApprovalKeys -InlineKeys $TrustedApprovalKeys -KeysPath $TrustedApprovalKeysPath -PolicyManifest $policyObj
    } catch {
        $keysError = $true
        Add-ClaimError 'CLAIMS_TRUSTED_KEYS_INVALID' 'trustedApprovalKeysPath' 'Trusted approval keys file is unreadable or invalid JSON.'
    }

    $needG9Sig = [bool]$RequireSignedApprovals -or -not [string]::IsNullOrWhiteSpace($G9ApprovalPath)
    $needG10Sig = (-not [string]::IsNullOrWhiteSpace($G10ApprovalPath)) -or ([bool]$RequireSignedApprovals -and $g10Confirmed)
    $verifiedActors = @{}
    $g9SigVerified = $false
    $g10SigVerified = $false
    if ($needG9Sig) {
        if ($keysError -or [string]::IsNullOrWhiteSpace($G9ApprovalPath) -or
            -not (Test-HandoverSignedGateApproval -ApprovalPath $G9ApprovalPath -ExpectedGate 'G9' -ExpectedCommitSha ([string]$ExpectedCommitSha) -ExpectedArtifactSha256 ([string]$ArtifactPackageSha256) -AsOfUtc $AsOfUtc -VerifiedActors $verifiedActors -TrustedKeys $trustedKeysMap)) {
            Add-ClaimError 'CLAIMS_G9_SIGNATURE_INVALID' 'G9' 'Signed G9 Release Authorization artifact is missing or failed ECDSA P-256 verification.'
        } else {
            $g9SigVerified = $true
        }
    }
    if ($needG10Sig) {
        if ($keysError -or [string]::IsNullOrWhiteSpace($G10ApprovalPath) -or
            -not (Test-HandoverSignedGateApproval -ApprovalPath $G10ApprovalPath -ExpectedGate 'G10' -ExpectedCommitSha ([string]$ExpectedCommitSha) -ExpectedArtifactSha256 ([string]$ArtifactPackageSha256) -AsOfUtc $AsOfUtc -VerifiedActors $verifiedActors -TrustedKeys $trustedKeysMap)) {
            Add-ClaimError 'CLAIMS_G10_SIGNATURE_INVALID' 'G10' 'Signed G10 Customer Acceptance Act artifact is missing or failed ECDSA P-256 verification.'
        } else {
            $g10SigVerified = $true
        }
        if ($ClientContour -and -not $g9SigVerified) {
            Add-ClaimError 'CLAIMS_G9_REQUIRED_BEFORE_G10' 'G9' 'G10 customer acceptance requires a verified G9 Release Authorization on the same archive.'
        }
    }
    if (-not $g9Confirmed -and $g9SigVerified) {
        Add-ClaimError 'CLAIMS_G9_DECISION_CONFLICT' 'G9' 'ReleaseAuthorizedG9 is false while a valid signed G9 approval artifact was supplied.'
    }
    if (-not $g10Confirmed -and $g10SigVerified) {
        Add-ClaimError 'CLAIMS_G10_DECISION_CONFLICT' 'G10' 'CustomerAcceptedG10 is false while a valid signed G10 approval artifact was supplied.'
    }
    $signedGatesVerified = if ($needG9Sig -or $needG10Sig) {
        ((-not $needG9Sig) -or $g9SigVerified) -and ((-not $needG10Sig) -or $g10SigVerified)
    } else {
        $false
    }

    $requiredIds = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    $reportedIds = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    if (-not $RequiredCheckIds -and $policyRequiredCheckIds.Count -eq 0) {
        Add-ClaimError 'CLAIMS_REQUIRED_CHECK_IDS' 'requiredCheckIds' 'A nonempty list of required check IDs is mandatory.'
    }
    foreach ($id in $RequiredCheckIds) {
        if ($id -isnot [string] -or [string]::IsNullOrWhiteSpace($id)) {
            Add-ClaimError 'CLAIMS_REQUIRED_CHECK_IDS' 'requiredCheckIds' 'Each required check ID must be a nonempty string.'
        } else {
            [void]$requiredIds.Add($id)
        }
    }
    foreach ($pidReq in $policyRequiredCheckIds) {
        if (-not $requiredIds.Contains($pidReq)) {
            Add-ClaimError 'CLAIMS_POLICY_CHECK_MISSING' $pidReq 'Claims dropped a requiredCheckId enforced by the protected policy manifest.'
        }
        [void]$requiredIds.Add($pidReq)
    }
    foreach ($check in $Checks) {
        $id = Get-HandoverClaimField -Item $check -Names @('id', 'name', 'check')
        $required = Get-HandoverClaimField -Item $check -Names @('required')
        $listed = $id -is [string] -and $requiredIds.Contains($id)
        if ($listed) { [void]$reportedIds.Add($id) }
        if ($listed -or $required -isnot [bool] -or $required) {
            $status = Get-HandoverClaimField -Item $check -Names @('status')
            $commit = Get-HandoverClaimField -Item $check -Names @('commitSha')
            if ($status -isnot [string] -or $status.ToUpperInvariant() -cne 'PASS' -or
                $commit -isnot [string] -or $commit -cne $ExpectedCommitSha) {
                Add-ClaimError 'CLAIMS_UNVERIFIED_CHECK' ([string]$id) 'Required checks must report PASS for the expected commit.'
            }
        }
    }
    foreach ($id in $requiredIds) {
        if (-not $reportedIds.Contains($id)) {
            Add-ClaimError 'CLAIMS_REQUIRED_CHECK_MISSING' $id 'The required check is missing from the report.'
        }
    }

    $waiverById = @{}
    $dateCulture = [Globalization.CultureInfo]::InvariantCulture
    $dateStyle = [Globalization.DateTimeStyles]::AssumeUniversal
    foreach ($waiver in $Waivers) {
        $fields = @{}
        foreach ($field in @('defectId', 'author', 'role', 'reason', 'approvedAt', 'expiresAt', 'artifactSha256')) {
            $value = Get-HandoverClaimField -Item $waiver -Names @($field)
            if ($value -is [string] -and -not [string]::IsNullOrWhiteSpace($value)) {
                $fields[$field] = $value
            }
        }
        $approvedAt = [datetimeoffset]::MinValue
        $expiresAt = [datetimeoffset]::MinValue
        if ($fields.Count -ne 7 -or $fields.role -cnotin @('owner', 'release-authority') -or
            $fields.artifactSha256 -cne $ArtifactPackageSha256 -or
            -not [datetimeoffset]::TryParse($fields.approvedAt, $dateCulture, $dateStyle, [ref]$approvedAt) -or
            -not [datetimeoffset]::TryParse($fields.expiresAt, $dateCulture, $dateStyle, [ref]$expiresAt) -or
            $approvedAt -gt $AsOfUtc -or $expiresAt -le $AsOfUtc) {
            Add-ClaimError 'CLAIMS_INVALID_WAIVER' 'waivers' 'Each waiver must name an authorized approver, be in effect, and bind to the artifact digest.'
        } else {
            $waiverById[$fields.defectId] = $true
        }
    }

    foreach ($defect in $OpenDefects) {
        $id = Get-HandoverClaimField -Item $defect -Names @('id', 'defectId', 'defect_id')
        $severity = Get-HandoverClaimField -Item $defect -Names @('severity', 'priority')
        $status = Get-HandoverClaimField -Item $defect -Names @('status', 'state')
        if ($id -isnot [string] -or [string]::IsNullOrWhiteSpace($id) -or
            $severity -isnot [string] -or [string]::IsNullOrWhiteSpace($severity) -or
            $status -isnot [string] -or [string]::IsNullOrWhiteSpace($status)) {
            Add-ClaimError 'CLAIMS_INVALID_DEFECT' 'openDefects' 'Each defect must have an ID, severity, and status.'
        } elseif ($severity.Trim() -in @('P0', 'P1') -and $status.Trim() -notin @('closed', 'resolved', 'fixed') -and
            -not $waiverById.ContainsKey($id)) {
            Add-ClaimError 'CLAIMS_OPEN_P0_P1_WITHOUT_WAIVER' $id 'An open P0/P1 defect lacks a valid artifact-bound waiver.'
        }
    }

    $verificationScope = if (-not $hasArchivePath) {
        'schema_only_archive_unchecked'
    } elseif ($signedGatesVerified) {
        'archive_and_signed_gates'
    } elseif ($policyBound) {
        'archive_bound_policy'
    } else {
        'archive_bound'
    }

    $diagPass = ($findings.Count -eq 0)
    $releaseEligible = $diagPass -and $archiveChecked -and $policyBound -and $g7Confirmed -and $g9Confirmed -and $g9SigVerified
    $customerAccepted = $releaseEligible -and $g10Confirmed -and $g10SigVerified
    $nextRequiredGate = if ($customerAccepted) {
        'NONE'
    } elseif ($releaseEligible) {
        'G10_CUSTOMER_ACCEPTANCE'
    } elseif ($diagPass -and $archiveChecked -and $policyBound) {
        'G9_RELEASE_AUTHORIZATION'
    } else {
        'POLICY_AND_ARCHIVE_BINDING'
    }

    return [pscustomobject][ordered]@{
        schemaVersion       = 1
        controlId           = 'ADR-04'
        status              = if ($findings.Count -eq 0) { 'pass' } else { 'fail' }
        verified            = ($findings.Count -eq 0)
        verificationScope   = $verificationScope
        archiveChecked      = $archiveChecked
        policyBound         = $policyBound
        signedGatesVerified = $signedGatesVerified
        deliveryReadiness   = [ordered]@{
            diagnosticVerified   = $diagPass
            releaseEligible      = $releaseEligible
            customerAccepted     = $customerAccepted
            g9SignatureVerified  = $g9SigVerified
            g10SignatureVerified = $g10SigVerified
            nextRequiredGate     = $nextRequiredGate
        }
        clientContour       = [bool]$ClientContour
        gateSeparation      = [ordered]@{
            g7Merge                = $g7Confirmed
            g9ReleaseAuthorization = $g9Confirmed
            g10CustomerAcceptance  = $g10Confirmed
            distinctGates          = $true
        }
        errorCount          = $findings.Count
        findings            = $findings.ToArray()
    }
}


function Test-DfInstalledArtifactSmokeVerify {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ManifestPath,
        [Parameter(Mandatory)][string]$TestedArtifactSha256,
        [Parameter(Mandatory)][string]$SmokeCommandResult
    )

    if (-not (Test-Path -LiteralPath $ManifestPath -PathType Leaf)) {
        return [pscustomobject][ordered]@{ status = 'fail'; verified = $false; reason = 'MANIFEST_MISSING' }
    }
    if ($TestedArtifactSha256 -notmatch '\A[0-9a-f]{64}\z') {
        return [pscustomobject][ordered]@{ status = 'fail'; verified = $false; reason = 'INVALID_TESTED_ARTIFACT_SHA256' }
    }
    $raw = $null
    try {
        $text = [IO.File]::ReadAllText($ManifestPath, $script:HandoverUtf8)
        if (-not [string]::IsNullOrWhiteSpace($text)) {
            $raw = $text | ConvertFrom-Json -AsHashtable
        }
    } catch {
        return [pscustomobject][ordered]@{ status = 'fail'; verified = $false; reason = 'MANIFEST_JSON_INVALID' }
    }
    if ($raw -isnot [System.Collections.IDictionary]) {
        return [pscustomobject][ordered]@{ status = 'fail'; verified = $false; reason = 'MANIFEST_JSON_INVALID' }
    }

    $matchedCount = 0
    if ($raw.ContainsKey('archiveSha256') -and [string]$raw['archiveSha256'] -ceq $TestedArtifactSha256) {
        $matchedCount++
    }
    if ($raw.ContainsKey('artifacts') -and $raw['artifacts'] -is [System.Collections.IList]) {
        foreach ($art in $raw['artifacts']) {
            if ($art -is [System.Collections.IDictionary] -and $art.ContainsKey('sha256') -and [string]$art['sha256'] -ceq $TestedArtifactSha256) {
                $matchedCount++
            }
        }
    }
    if ($matchedCount -eq 0 -or $SmokeCommandResult -cne 'PASS') {
        return [pscustomobject][ordered]@{
            status   = 'fail'
            verified = $false
            reason   = if ($matchedCount -eq 0) { 'SMOKE_VERIFY_SHA_MISMATCH' } else { 'SMOKE_VERIFY_FAILED' }
        }
    }
    return [pscustomobject][ordered]@{
        status               = 'pass'
        verified             = $true
        testedArtifactSha256 = $TestedArtifactSha256
        matchedArtifacts     = $matchedCount
    }
}

function Test-DfFourWayAcceptanceSplit {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][ValidateSet('TASK_ACCEPTED', 'MERGED', 'DELIVERED', 'CUSTOMER_ACCEPTED')][string]$Stage,
        [bool]$OwnerSigned = $false,
        [string]$SignerIdentity = '',
        [string]$ArtifactSha256 = '',
        [bool]$AutoTimerExpired = $false,
        [string]$IrreversibleAction = ''
    )

    $canonicalStage = $Stage.Trim().ToUpperInvariant()
    if (-not [string]::IsNullOrWhiteSpace($IrreversibleAction) -and $IrreversibleAction -notin @('push_main', 'release', 'client_egress')) {
        return [pscustomobject][ordered]@{ allowed = $false; stage = $canonicalStage; reason = 'UNKNOWN_IRREVERSIBLE_ACTION' }
    }
    $hasAttested = $OwnerSigned -and (-not [string]::IsNullOrWhiteSpace($SignerIdentity)) -and ($ArtifactSha256 -match '\A[0-9a-f]{64}\z')
    if ($IrreversibleAction -in @('push_main', 'release', 'client_egress') -and -not $hasAttested) {
        return [pscustomobject][ordered]@{ allowed = $false; stage = $canonicalStage; reason = 'OWNER_SIGNATURE_REQUIRED' }
    }
    if ($canonicalStage -ceq 'CUSTOMER_ACCEPTED' -and -not $hasAttested) {
        $why = if ($AutoTimerExpired) { 'TIMER_AUTO_ACCEPTANCE_FORBIDDEN' } else { 'OWNER_SIGNATURE_REQUIRED' }
        return [pscustomobject][ordered]@{ allowed = $false; stage = $canonicalStage; reason = $why }
    }
    return [pscustomobject][ordered]@{ allowed = $true; stage = $canonicalStage; reason = $null }
}

function Test-DfDecommissioningReadiness {
    <#
    .SYNOPSIS
    Verifies project decommissioning (RETIRED) checklist completion, Clean-Room verification, and backup archive readiness.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ProjectRoot,
        [string]$CleanRoomReportPath = '',
        [string]$BackupManifestPath = '',
        [string]$BackupArchivePath = ''
    )

    $root = Assert-HandoverLocalPath -Path $ProjectRoot -MustExist $true
    if (-not [IO.Directory]::Exists($root)) { throw 'DECOMM_PROJECT_NOT_DIR' }

    $findings = [Collections.Generic.List[object]]::new()
    $uncheckedCount = 0

    $checklistPath = Join-Path $root 'RETIRED-CHECKLIST.md'
    if (-not [IO.File]::Exists($checklistPath)) {
        Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'DECOMM_CHECKLIST_MISSING' -Target 'RETIRED-CHECKLIST.md' -Message 'RETIRED-CHECKLIST.md is required before decommissioning.'
    } else {
        $chkRaw = [IO.File]::ReadAllText($checklistPath, $script:HandoverUtf8)
        $uncheckedMatches = [regex]::Matches($chkRaw, '(?m)^\s*-\s*\[\s\]')
        $uncheckedCount = $uncheckedMatches.Count
        if ($uncheckedCount -gt 0) {
            Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'DECOMM_UNCHECKED_ITEMS' -Target 'RETIRED-CHECKLIST.md' -Message "RETIRED-CHECKLIST.md still has $uncheckedCount unchecked item(s)."
        }
    }

    if (-not [string]::IsNullOrWhiteSpace($CleanRoomReportPath)) {
        $safeCr = Assert-HandoverLocalPath -Path $CleanRoomReportPath -MustExist $false
        if (-not [IO.File]::Exists($safeCr)) {
            Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'DECOMM_CLEANROOM_NOT_VERIFIED' -Target 'cleanroom' -Message 'Clean-room report file not found.'
        } else {
            try {
                $crObj = [IO.File]::ReadAllText($safeCr, $script:HandoverUtf8) | ConvertFrom-Json -AsHashtable
                $crErrCount = if ($crObj -and $crObj.ContainsKey('errorCount')) { [int]$crObj['errorCount'] } else { -1 }
                $crHasFindings = ($crObj -and $crObj.ContainsKey('findings') -and $null -ne $crObj['findings'])
                $crHasErrorItem = $crHasFindings -and (@($crObj['findings'] | Where-Object { $_ -and ([string]$_['severity']) -ceq 'ERROR' }).Count -gt 0)
                if (-not $crObj -or [string]$crObj['status'] -cne 'pass' -or -not $crHasFindings -or $crErrCount -ne 0 -or $crHasErrorItem) {
                    Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'DECOMM_CLEANROOM_NOT_VERIFIED' -Target 'cleanroom' -Message 'Clean-room handover verification report is missing required errorCount/findings fields or did not pass.'
                }
            } catch {
                Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'DECOMM_CLEANROOM_NOT_VERIFIED' -Target 'cleanroom' -Message 'Clean-room report failed JSON parse.'
            }
        }
    } else {
        Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'DECOMM_CLEANROOM_NOT_VERIFIED' -Target 'cleanroom' -Message 'Clean-room report path was not provided.'
    }

    if (-not [string]::IsNullOrWhiteSpace($BackupManifestPath)) {
        $safeBak = Assert-HandoverLocalPath -Path $BackupManifestPath -MustExist $false
        if (-not [IO.File]::Exists($safeBak)) {
            Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'DECOMM_BACKUP_MISSING' -Target 'backup' -Message 'Backup manifest file not found.'
        } else {
            try {
                $bakObj = [IO.File]::ReadAllText($safeBak, $script:HandoverUtf8) | ConvertFrom-Json -AsHashtable
                $fileCnt = if ($bakObj -and $bakObj.ContainsKey('fileCount')) { [int]$bakObj['fileCount'] } else { 0 }
                $archSha = if ($bakObj -and $bakObj.ContainsKey('archiveSha256')) { [string]$bakObj['archiveSha256'] } else { '' }
                $hasValidArchSha = ($archSha -cmatch '\A[0-9a-fA-F]{64}\z') -and ($archSha -cnotmatch '\A0+\z')
                $hasEntries = ($bakObj -and $bakObj.ContainsKey('files') -and @($bakObj['files']).Count -gt 0) -or ($bakObj -and $bakObj.ContainsKey('entries') -and @($bakObj['entries']).Count -gt 0)
                if ($fileCnt -le 0 -or (-not $hasValidArchSha -and -not $hasEntries)) {
                    Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'DECOMM_BACKUP_MISSING' -Target 'backup' -Message 'Backup manifest is missing protected files, archiveSha256, or verified entries.'
                } elseif (-not $hasValidArchSha) {
                    Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'DECOMM_BACKUP_ARCHIVE_MISSING' -Target 'backup' -Message 'Backup manifest is missing a valid 64-hex archiveSha256 for artifact verification.'
                } else {
                    # Resolve and verify actual backup ZIP artifact on disk (KMI-002 / T-522).
                    $resolvedZip = $null
                    $bakDir = Split-Path -Parent $safeBak
                    if (-not [string]::IsNullOrWhiteSpace($BackupArchivePath)) {
                        $cand = Assert-HandoverLocalPath -Path $BackupArchivePath -MustExist $false
                        if ([IO.File]::Exists($cand)) { $resolvedZip = $cand }
                    } else {
                        $declaredArch = ''
                        if ($bakObj.ContainsKey('archivePath') -and -not [string]::IsNullOrWhiteSpace([string]$bakObj['archivePath'])) {
                            $declaredArch = [string]$bakObj['archivePath']
                        } elseif ($bakObj.ContainsKey('archiveFile') -and -not [string]::IsNullOrWhiteSpace([string]$bakObj['archiveFile'])) {
                            $declaredArch = [string]$bakObj['archiveFile']
                        }
                        if (-not [string]::IsNullOrWhiteSpace($declaredArch)) {
                            $leafName = [IO.Path]::GetFileName($declaredArch)
                            if ($leafName -ceq $declaredArch -or (-not $declaredArch.Contains('..') -and -not [IO.Path]::IsPathRooted($declaredArch))) {
                                $cand = Assert-HandoverLocalPath -Path (Join-Path $bakDir $declaredArch) -MustExist $false
                                if ([IO.File]::Exists($cand)) { $resolvedZip = $cand }
                            }
                        }
                        if ($null -eq $resolvedZip) {
                            $stem = [IO.Path]::GetFileName($safeBak)
                            foreach ($suf in @('.sha256.json', '.manifest.json', '.json')) {
                                if ($stem.EndsWith($suf, [StringComparison]::OrdinalIgnoreCase)) {
                                    $baseName = $stem.Substring(0, $stem.Length - $suf.Length)
                                    $candZip = Join-Path $bakDir ($baseName.EndsWith('.zip', [StringComparison]::OrdinalIgnoreCase) ? $baseName : "$baseName.zip")
                                    if ([IO.File]::Exists($candZip)) { $resolvedZip = $candZip; break }
                                }
                            }
                        }
                    }

                    if ($null -eq $resolvedZip) {
                        Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'DECOMM_BACKUP_ARCHIVE_MISSING' -Target 'backup' -Message 'Backup ZIP archive referenced by manifest was not found on disk.'
                    } else {
                        $actualZipSha = Get-HandoverFileSha256Hex -FilePath $resolvedZip
                        if ($actualZipSha -cne $archSha.ToLowerInvariant()) {
                            Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'DECOMM_BACKUP_SHA_MISMATCH' -Target 'backup' -Message 'Backup ZIP archive SHA-256 does not match manifest archiveSha256.'
                        } else {
                            try {
                                $zStream = [IO.File]::OpenRead($resolvedZip)
                                try {
                                    $zArch = [IO.Compression.ZipArchive]::new($zStream, [IO.Compression.ZipArchiveMode]::Read, $false)
                                    try {
                                        $hasBakManEntry = ($null -ne $zArch.GetEntry('BACKUP-MANIFEST.json'))
                                        if (-not $hasBakManEntry -or $zArch.Entries.Count -eq 0) {
                                            Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'DECOMM_BACKUP_ARCHIVE_CORRUPT' -Target 'backup' -Message 'Backup ZIP archive is missing BACKUP-MANIFEST.json or has zero entries.'
                                        }
                                    } finally { $zArch.Dispose() }
                                } finally { $zStream.Dispose() }
                            } catch {
                                Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'DECOMM_BACKUP_ARCHIVE_CORRUPT' -Target 'backup' -Message 'Backup ZIP archive could not be opened as a valid ZIP archive.'
                            }
                        }
                    }
                }
            } catch {
                Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'DECOMM_BACKUP_MISSING' -Target 'backup' -Message 'Backup manifest failed JSON parse.'
            }
        }
    } else {
        Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'DECOMM_BACKUP_MISSING' -Target 'backup' -Message 'Backup manifest path was not provided.'
    }

    $lcPath = Join-Path $root 'plan/lifecycle-state.json'
    if ([IO.File]::Exists($lcPath)) {
        try {
            $lcObj = [IO.File]::ReadAllText($lcPath, $script:HandoverUtf8) | ConvertFrom-Json -AsHashtable
            $state = [string]$lcObj['currentState']
            if ($state -cin @('IN_PROGRESS', 'IMPLEMENTING')) {
                Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'DECOMM_ACTIVE_LIFECYCLE_STATE' -Target 'plan/lifecycle-state.json' -Message "Project lifecycle state is still active ($state)."
            }
        } catch {
            Add-CleanRoomFinding -Findings $findings -Severity 'WARN' -Code 'DECOMM_LIFECYCLE_UNREADABLE' -Target 'plan/lifecycle-state.json' -Message 'Could not parse plan/lifecycle-state.json.'
        }
    }

    $errCount = @($findings | Where-Object { $_['severity'] -ceq 'ERROR' }).Count
    return [pscustomobject][ordered]@{
        schemaVersion        = 1
        status               = if ($errCount -eq 0) { 'pass' } else { 'fail' }
        readyForDecommission = ($errCount -eq 0)
        uncheckedItems       = $uncheckedCount
        errorCount           = $errCount
        findings             = @($findings)
    }
}
