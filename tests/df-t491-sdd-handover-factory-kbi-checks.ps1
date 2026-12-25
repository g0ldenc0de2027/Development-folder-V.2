#Requires -Version 7.6
param(
    [string]$V2Root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$script:T491Passed = 0
$script:T491Failed = 0
$utf8 = [Text.UTF8Encoding]::new($false)
$latin1 = [Text.Encoding]::GetEncoding(28591)

function Assert-T491([bool]$Condition, [string]$Name) {
    if ($Condition) {
        $script:T491Passed++
        Write-Host "PASS: $Name"
    } else {
        $script:T491Failed++
        Write-Host "FAIL: $Name"
    }
}

function Invoke-T491Check([string]$Name, [scriptblock]$Body) {
    try {
        Assert-T491 ([bool](& $Body)) $Name
    } catch {
        Assert-T491 $false "$Name :: $($_.Exception.Message)"
    }
}

function Get-T491Prop($Object, [string]$Name) {
    if ($null -eq $Object) { return $null }
    $prop = $Object.PSObject.Properties[$Name]
    if ($null -eq $prop) { return $null }
    return $prop.Value
}

function Write-T491Text([string]$Path, [string]$Text, [Text.Encoding]$Encoding = $null) {
    $enc = if ($null -ne $Encoding) { $Encoding } else { $utf8 }
    [IO.File]::WriteAllText($Path, $Text, $enc)
}

function Get-T491Sha256([byte[]]$Bytes) {
    return [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($Bytes)).ToLowerInvariant()
}

function Invoke-T491Git {
    param(
        [Parameter(Mandatory)][string]$Dir,
        [Parameter(Mandatory)][string[]]$Args,
        [string]$EmptyCfg = ''
    )
    $gitExe = (Get-Command git -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
    $psi = [Diagnostics.ProcessStartInfo]::new($gitExe)
    $psi.UseShellExecute = $false
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.StandardOutputEncoding = [Text.UTF8Encoding]::new($false, $true)
    $psi.StandardErrorEncoding = $psi.StandardOutputEncoding
    foreach ($name in @($psi.Environment.Keys)) {
        if ($name.StartsWith('GIT_', [StringComparison]::OrdinalIgnoreCase)) { $null = $psi.Environment.Remove($name) }
    }
    $psi.Environment['GIT_CONFIG_NOSYSTEM'] = '1'
    if (-not [string]::IsNullOrWhiteSpace($EmptyCfg)) { $psi.Environment['GIT_CONFIG_GLOBAL'] = $EmptyCfg }
    $psi.Environment['GCM_INTERACTIVE'] = 'never'
    $psi.Environment['LC_ALL'] = 'C'
    foreach ($a in (@('-C', $Dir) + $Args)) { $psi.ArgumentList.Add($a) }
    $proc = [Diagnostics.Process]::Start($psi)
    try {
        $outTask = $proc.StandardOutput.ReadToEndAsync()
        $errTask = $proc.StandardError.ReadToEndAsync()
        if (-not $proc.WaitForExit(30000)) { try { $proc.Kill($true) } catch { [void]$_.Exception.Message }; throw 'T491_GIT_TIMEOUT' }
        $out = $outTask.GetAwaiter().GetResult()
        $err = $errTask.GetAwaiter().GetResult()
        if ($proc.ExitCode -ne 0) { throw "T491_GIT_FAILED ($($Args -join ' ')): $err" }
        return $out.Trim()
    } finally {
        $proc.Dispose()
    }
}

function New-T491GitRepo {
    param([Parameter(Mandatory)][string]$Dir, [string]$EmptyCfg = '')
    [void][IO.Directory]::CreateDirectory($Dir)
    $null = Invoke-T491Git -Dir $Dir -Args @('init', '--initial-branch=main') -EmptyCfg $EmptyCfg
    $null = Invoke-T491Git -Dir $Dir -Args @('config', 'user.name', 'g0ldenc0de2027') -EmptyCfg $EmptyCfg
    $null = Invoke-T491Git -Dir $Dir -Args @('config', 'user.email', '351911852+g0ldenc0de2027@users.noreply.github.com') -EmptyCfg $EmptyCfg
}

function New-T491SignedApproval {
    param(
        [Parameter(Mandatory)][string]$Path,
        [Parameter(Mandatory)][string]$Gate,
        [Parameter(Mandatory)][string]$Role,
        [Parameter(Mandatory)][string]$ApprovedBy,
        [Parameter(Mandatory)][string]$CommitSha,
        [Parameter(Mandatory)][string]$ArtifactSha256,
        [Parameter(Mandatory)][Security.Cryptography.ECDsa]$Key
    )
    $payload = [ordered]@{
        gate           = $Gate
        approvedBy     = $ApprovedBy
        role           = $Role
        commitSha      = $CommitSha
        artifactSha256 = $ArtifactSha256
        expiresAt      = '2099-01-01T00:00:00Z'
    }
    $payload['signatureBase64'] = [Convert]::ToBase64String(
        $Key.SignData($utf8.GetBytes(($payload | ConvertTo-Json -Compress)), [Security.Cryptography.HashAlgorithmName]::SHA256))
    Write-T491Text $Path (($payload | ConvertTo-Json -Depth 4 -Compress) + "`n")
}

function New-T491ConvergeFixture {
    param([Parameter(Mandatory)][string]$Dir, [string]$EmptyCfg = '')
    foreach ($sub in @('spec', 'plan', 'tests', 'evidence')) {
        [void][IO.Directory]::CreateDirectory((Join-Path $Dir $sub))
    }
    Write-T491Text (Join-Path $Dir 'spec/spec.md') "# Spec`n### FR-001 — One`n- **Priority:** Must`n"
    Write-T491Text (Join-Path $Dir 'tests/fr001.test.ps1') "Write-Output 1`n"
    New-T491GitRepo -Dir $Dir -EmptyCfg $EmptyCfg
    $null = Invoke-T491Git -Dir $Dir -Args @('add', 'spec/spec.md', 'tests/fr001.test.ps1') -EmptyCfg $EmptyCfg
    $null = Invoke-T491Git -Dir $Dir -Args @('commit', '-m', 'seed converge fixture') -EmptyCfg $EmptyCfg
    $sha = Invoke-T491Git -Dir $Dir -Args @('rev-parse', 'HEAD') -EmptyCfg $EmptyCfg
    $testSha = Get-T491Sha256 ([IO.File]::ReadAllBytes((Join-Path $Dir 'tests/fr001.test.ps1')))
    Write-T491Text (Join-Path $Dir 'plan/traceability.csv') "req_id,test_id,ev_id,ev_sha,ev_status,status`nFR-001,tests/fr001.test.ps1,EV-001,$sha,PASS,done`n"
    return [pscustomobject]@{
        Sha     = $sha
        TestSha = $testSha
        Rep     = (Join-Path $Dir 'evidence/EV-001.json')
        Test    = (Join-Path $Dir 'tests/fr001.test.ps1')
    }
}

function New-T491IntakeFixture {
    param([Parameter(Mandatory)][string]$Dir)
    foreach ($sub in @('intake', 'spec')) {
        [void][IO.Directory]::CreateDirectory((Join-Path $Dir $sub))
    }
    $traps = (1..12 | ForEach-Object { "- [x] B$('{0:D2}' -f $_) Category $_" }) -join "`n"
    $rows = (1..12 | ForEach-Object {
        "| Q-$('{0:D3}' -f $_) | B$('{0:D2}' -f $_) | Question $($_)? | NORMAL | owner | RESOLVED | Confirmed requirement $_ |"
    }) -join "`n"
    Write-T491Text (Join-Path $Dir 'intake/protocol.md') ("# Protocol`n| # | Факт | Интерпретация | Догадка |`n|---|---|---|---|`n| 1 | Real quote | Real mapping | ASM-001 |`n`n$traps`n")
    Write-T491Text (Join-Path $Dir 'intake/questions.md') ("# Questions`n| ID | Category | Question | Severity | Owner | Status | Answer |`n|---|---|---|---|---|---|---|`n$rows`n")
    Write-T491Text (Join-Path $Dir 'intake/assumptions.md') "### ASM-001`n- owner: owner`n- verify_by: 2026-12-20`n"
    Write-T491Text (Join-Path $Dir 'spec/glossary.md') "# Glossary`n| Term | Definition | Owner |`n|---|---|---|`n| Job | Async unit | owner |`n"
}

function New-T491LifecycleState {
    param(
        [Parameter(Mandatory)][string]$Dir,
        [Parameter(Mandatory)][string]$State,
        [string]$GateProfile = 'internal',
        [string[]]$RequiredGates = @('G4', 'G7', 'G6'),
        [bool]$IncludeGateFields = $true
    )
    [void][IO.Directory]::CreateDirectory((Join-Path $Dir 'plan'))
    $obj = [ordered]@{
        schemaVersion  = 1
        currentState   = $State
        riskProfile    = 'Full'
        humanOverrides = @()
    }
    if ($IncludeGateFields) {
        $obj['gateProfile'] = $GateProfile
        $obj['requiredGates'] = @($RequiredGates)
    }
    Write-T491Text (Join-Path $Dir 'plan/lifecycle-state.json') (($obj | ConvertTo-Json -Depth 4 -Compress) + "`n")
}

$fixtureRoot = Join-Path ([IO.Path]::GetTempPath()) ('t491-qa-' + [guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($fixtureRoot)
$emptyCfg = if ([IO.File]::Exists((Join-Path $V2Root 'config/git-empty.config'))) {
    (Join-Path $V2Root 'config/git-empty.config')
} else {
    ''
}
$ownerKey = [Security.Cryptography.ECDsa]::Create([Security.Cryptography.ECCurve+NamedCurves]::nistP256)
$customerKey = [Security.Cryptography.ECDsa]::Create([Security.Cryptography.ECCurve+NamedCurves]::nistP256)

try {
    $handoverMod = Import-Module (Join-Path $V2Root 'scripts/lib/ProjectHandover.psm1') -Force -PassThru
    Import-Module (Join-Path $V2Root 'scripts/lib/SpecEngine.psm1') -Force
    Import-Module (Join-Path $V2Root 'scripts/lib/ProjectFactory.psm1') -Force
    Import-Module (Join-Path $V2Root 'scripts/lib/KbIngest.psm1') -Force

    # ---- C01: HandoverGuards structured fail, ClientContour signed approvals, G10 self-sign, commit pinning ----
    $c01Dir = Join-Path $fixtureRoot 'c01-claims'
    [void][IO.Directory]::CreateDirectory($c01Dir)
    $c01Commit = 'a' * 40
    $archivePath = Join-Path $c01Dir 'claims-archive.zip'
    Write-T491Text $archivePath 'archive-bytes-for-digest-only'
    $pkgSha = Get-T491Sha256 ([IO.File]::ReadAllBytes($archivePath))
    $keysPath = Join-Path $c01Dir 'trusted-keys.json'
    Write-T491Text $keysPath (@{
        owner    = ($ownerKey.ExportSubjectPublicKeyInfoPem() -replace "`r`n", "`n")
        customer = ($customerKey.ExportSubjectPublicKeyInfoPem() -replace "`r`n", "`n")
    } | ConvertTo-Json -Depth 4)
    $policyPath = Join-Path $c01Dir 'policy.json'
    Write-T491Text $policyPath (@{
        expectedCommitSha = $c01Commit
        requiredCheckIds  = @('unit')
    } | ConvertTo-Json -Depth 4)
    $g9Path = Join-Path $c01Dir 'g9.json'
    $g10Path = Join-Path $c01Dir 'g10.json'
    $ownerG10Path = Join-Path $c01Dir 'g10-owner-self-sign.json'
    New-T491SignedApproval -Path $g9Path -Gate 'G9' -Role 'owner' -ApprovedBy 'studio-owner' -CommitSha $c01Commit -ArtifactSha256 $pkgSha -Key $ownerKey
    New-T491SignedApproval -Path $g10Path -Gate 'G10' -Role 'customer' -ApprovedBy 'acme-rep' -CommitSha $c01Commit -ArtifactSha256 $pkgSha -Key $customerKey
    New-T491SignedApproval -Path $ownerG10Path -Gate 'G10' -Role 'owner' -ApprovedBy 'studio-owner' -CommitSha $c01Commit -ArtifactSha256 $pkgSha -Key $ownerKey
    $baseClaims = @{
        SchemaVersion         = 2
        ExpectedCommitSha     = $c01Commit
        ReportedCommitSha     = $c01Commit
        TestedPackageSha256   = $pkgSha
        ArtifactPackageSha256 = $pkgSha
        ArchivePath           = $archivePath
        PolicyManifestPath    = $policyPath
        G9ApprovalPath        = $g9Path
        G10ApprovalPath       = $g10Path
        TrustedApprovalKeysPath = $keysPath
        RequiredCheckIds      = @('unit')
        Checks                = @(@{ id = 'unit'; status = 'PASS'; commitSha = $c01Commit })
        G7Merged              = $true
        ReleaseAuthorizedG9   = $true
        CustomerAcceptedG10   = $true
        AsOfUtc               = [datetimeoffset]::UtcNow
    }

    Invoke-T491Check 'C01: missing/corrupt G9/G10 JSON returns structured fail without unhandled KB2_PATH_NOT_FOUND' {
        $missingG9 = Join-Path $c01Dir 'g9-missing.json'
        $corruptG10 = Join-Path $c01Dir 'g10-corrupt.json'
        Write-T491Text $corruptG10 '{not valid json'
        $res = Test-DfDeliveryClaimsGuard @baseClaims -G9ApprovalPath $missingG9 -G10ApprovalPath $corruptG10 -ClientContour
        $codes = @($res.findings | ForEach-Object { [string]$_.code })
        return ($res.status -ceq 'fail' -and $res.errorCount -gt 0 -and
            $codes -ccontains 'CLAIMS_G9_SIGNATURE_INVALID' -and
            $codes -ccontains 'CLAIMS_G10_SIGNATURE_INVALID')
    }

    Invoke-T491Check 'C01: -ClientContour enforces signed approvals even when requireSignedApprovals is omitted' {
        $pass = Test-DfDeliveryClaimsGuard @baseClaims -ClientContour
        $noG10 = Test-DfDeliveryClaimsGuard @baseClaims -G10ApprovalPath '' -ClientContour
        $codes = @($noG10.findings | ForEach-Object { [string]$_.code })
        return ($pass.status -ceq 'pass' -and $pass.signedGatesVerified -eq $true -and
            $noG10.status -ceq 'fail' -and $codes -ccontains 'CLAIMS_G10_SIGNATURE_INVALID')
    }

    Invoke-T491Check 'C01: owner self-signed G10 approval is rejected' {
        $res = Test-DfDeliveryClaimsGuard @baseClaims -G10ApprovalPath $ownerG10Path -ClientContour
        $codes = @($res.findings | ForEach-Object { [string]$_.code })
        return ($res.status -ceq 'fail' -and $codes -ccontains 'CLAIMS_G10_SIGNATURE_INVALID')
    }

    Invoke-T491Check 'C01: expectedCommitSha mismatch sets policyBound = $false' {
        $mismatchPolicy = Join-Path $c01Dir 'policy-commit-mismatch.json'
        Write-T491Text $mismatchPolicy (@{
            expectedCommitSha = ('0' * 40)
            requiredCheckIds  = @('unit')
        } | ConvertTo-Json -Depth 4)
        $res = Test-DfDeliveryClaimsGuard @baseClaims -PolicyManifestPath $mismatchPolicy -ClientContour
        $codes = @($res.findings | ForEach-Object { [string]$_.code })
        return ($res.status -ceq 'fail' -and $res.policyBound -eq $false -and
            $codes -ccontains 'CLAIMS_POLICY_COMMIT_MISMATCH')
    }

    # ---- C02: flat report req_id/test_id, batch top-level status, missing test files ----
    $c02Dir = Join-Path $fixtureRoot 'c02-evidence'
    $c02 = New-T491ConvergeFixture -Dir $c02Dir -EmptyCfg $emptyCfg
    $c02ValidFlat = @{
        ev_id        = 'EV-001'
        req_id       = 'FR-001'
        test_id      = 'tests/fr001.test.ps1'
        status       = 'PASS'
        commit_sha   = $c02.Sha
        test_sha256  = $c02.TestSha
    }

    Invoke-T491Check 'C02: flat report missing req_id or test_id fails closed' {
        $noReq = $c02ValidFlat.Clone()
        $noReq.Remove('req_id')
        Write-T491Text $c02.Rep (($noReq | ConvertTo-Json -Compress) + "`n")
        $r1 = Invoke-DfSpecConverge -ProjectRoot $c02Dir -RequireEvidenceReports -Strict
        $noTest = $c02ValidFlat.Clone()
        $noTest.Remove('test_id')
        Write-T491Text $c02.Rep (($noTest | ConvertTo-Json -Compress) + "`n")
        $r2 = Invoke-DfSpecConverge -ProjectRoot $c02Dir -RequireEvidenceReports -Strict
        Write-T491Text $c02.Rep (($c02ValidFlat | ConvertTo-Json -Compress) + "`n")
        $rOk = Invoke-DfSpecConverge -ProjectRoot $c02Dir -RequireEvidenceReports -Strict
        return ($r1.status -ceq 'fail' -and $r1.verifiedEvidenceReports -eq 0 -and
            (@($r1.items | ForEach-Object evidenceIssue) -ccontains 'EVIDENCE_REQ_ID_MISSING') -and
            $r2.status -ceq 'fail' -and $r2.verifiedEvidenceReports -eq 0 -and
            (@($r2.items | ForEach-Object evidenceIssue) -ccontains 'EVIDENCE_TEST_ID_MISSING') -and
            $rOk.status -ceq 'pass' -and $rOk.verifiedEvidenceReports -eq 1)
    }

    Invoke-T491Check "C02: batch report with top-level status='FAIL' and PASS entry fails closed" {
        $failBatch = @{
            ev_id      = 'EV-001'
            status     = 'FAIL'
            commit_sha = $c02.Sha
            results    = @(@{
                req_id      = 'FR-001'
                test_id     = 'tests/fr001.test.ps1'
                status      = 'PASS'
                test_sha256 = $c02.TestSha
            })
        }
        Write-T491Text $c02.Rep (($failBatch | ConvertTo-Json -Depth 5 -Compress) + "`n")
        $rFail = Invoke-DfSpecConverge -ProjectRoot $c02Dir -RequireEvidenceReports -Strict
        $passBatch = $failBatch.Clone()
        $passBatch['status'] = 'PASS'
        Write-T491Text $c02.Rep (($passBatch | ConvertTo-Json -Depth 5 -Compress) + "`n")
        $rPass = Invoke-DfSpecConverge -ProjectRoot $c02Dir -RequireEvidenceReports -Strict
        return ($rFail.status -ceq 'fail' -and $rFail.verifiedEvidenceReports -eq 0 -and
            $rPass.status -ceq 'pass' -and $rPass.verifiedEvidenceReports -eq 1)
    }

    Invoke-T491Check 'C02: missing test file yields verifiedEvidenceReports -eq 0' {
        $backupTest = $c02.Test + '.bak'
        [IO.File]::Move($c02.Test, $backupTest)
        try {
            Write-T491Text $c02.Rep (($c02ValidFlat | ConvertTo-Json -Compress) + "`n")
            $res = Invoke-DfSpecConverge -ProjectRoot $c02Dir -RequireEvidenceReports -Strict
            return ($res.status -ceq 'fail' -and $res.verifiedEvidenceReports -eq 0 -and
                (@($res.items | ForEach-Object evidenceIssue) -ccontains 'EVIDENCE_TEST_MISSING'))
        } finally {
            if ([IO.File]::Exists($backupTest)) { [IO.File]::Move($backupTest, $c02.Test) }
        }
    }

    # ---- C03: placeholder normalization and mandatory traps without -Strict ----
    $c03Dir = Join-Path $fixtureRoot 'c03-intake'
    New-T491IntakeFixture -Dir $c03Dir
    $c03Proto = Join-Path $c03Dir 'intake/protocol.md'
    $c03Quest = Join-Path $c03Dir 'intake/questions.md'
    $c03QuestGood = [IO.File]::ReadAllText($c03Quest, $utf8)
    $c03ProtoGood = [IO.File]::ReadAllText($c03Proto, $utf8)

    Invoke-T491Check 'C03: Pending., _TBD_, **TBD**, N/A (   ) fail intake placeholder normalization' {
        $clean = Invoke-DfIntakeAudit -ProjectRoot $c03Dir -RiskProfile 'Standard' -Strict
        if ($clean.status -cne 'pass') { return $false }
        $allBlocked = $true
        foreach ($placeholder in @('Pending.', '_TBD_', '**TBD**', 'N/A (   )')) {
            $mutated = $c03QuestGood.Replace('Confirmed requirement 1', $placeholder)
            Write-T491Text $c03Quest $mutated
            $res = Invoke-DfIntakeAudit -ProjectRoot $c03Dir -RiskProfile 'Standard' -Strict
            $codes = @($res.findings | ForEach-Object { [string]$_.code })
            if (-not ($res.status -ceq 'fail' -and $codes -ccontains 'INTAKE_PLACEHOLDER_ANSWER')) { $allBlocked = $false }
        }
        $naStatus = $c03QuestGood.Replace('| NORMAL | owner | RESOLVED | Confirmed requirement 1 |', '| NORMAL | owner | N/A (   ) | N/A (   ) |')
        Write-T491Text $c03Quest $naStatus
        $resNa = Invoke-DfIntakeAudit -ProjectRoot $c03Dir -RiskProfile 'Standard' -Strict
        $naCodes = @($resNa.findings | ForEach-Object { [string]$_.code })
        Write-T491Text $c03Quest $c03QuestGood
        return ($allBlocked -and $resNa.status -ceq 'fail' -and $naCodes -ccontains 'INTAKE_NA_REASON_MISSING')
    }

    Invoke-T491Check 'C03: removing mandatory traps fails Standard and Full intake even without -Strict' {
        $protoMissing = ($c03ProtoGood -split "`n" | Where-Object { $_ -notmatch '^- \[x\] B03\b' }) -join "`n"
        $questMissing = ($c03QuestGood -split "`n" | Where-Object { $_ -notmatch '^\| Q-003 \| B03 \|' }) -join "`n"
        Write-T491Text $c03Proto ($protoMissing + "`n")
        Write-T491Text $c03Quest ($questMissing + "`n")
        try {
            $std = Invoke-DfIntakeAudit -ProjectRoot $c03Dir -RiskProfile 'Standard'
            $full = Invoke-DfIntakeAudit -ProjectRoot $c03Dir -RiskProfile 'Full'
            $stdCodes = @($std.findings | ForEach-Object { [string]$_.code })
            $fullCodes = @($full.findings | ForEach-Object { [string]$_.code })
            return ($std.status -ceq 'fail' -and (Get-T491Prop $std 'errorCount') -gt 0 -and
                $stdCodes -ccontains 'INTAKE_TRAP_GALLERY_MISSING_IDS' -and
                $stdCodes -ccontains 'INTAKE_QUESTIONS_MISSING_TRAP_IDS' -and
                $full.status -ceq 'fail' -and (Get-T491Prop $full 'errorCount') -gt 0 -and
                $fullCodes -ccontains 'INTAKE_TRAP_GALLERY_MISSING_IDS' -and
                $fullCodes -ccontains 'INTAKE_QUESTIONS_MISSING_TRAP_IDS')
        } finally {
            Write-T491Text $c03Proto $c03ProtoGood
            Write-T491Text $c03Quest $c03QuestGood
        }
    }

    # ---- C04: orphan components.responses.Problem vs operation $ref ----
    $c04Dir = Join-Path $fixtureRoot 'c04-contract'
    [void][IO.Directory]::CreateDirectory((Join-Path $c04Dir 'contracts'))
    $c04OrphanYaml = @(
        'openapi: 3.1.0',
        'info:',
        '  title: Problem Ref Contract',
        '  version: 1.0.0',
        'paths:',
        '  /health:',
        '    get:',
        '      responses:',
        "        '200':",
        '          description: OK',
        'components:',
        '  schemas:',
        '    ProblemDetails:',
        '      type: object',
        '      properties:',
        '        type:',
        '          type: string',
        '        title:',
        '          type: string',
        '        status:',
        '          type: integer',
        '  responses:',
        '    Problem:',
        '      description: RFC 9457 problem',
        '      content:',
        '        application/problem+json:',
        '          schema:',
        '            $ref: ''#/components/schemas/ProblemDetails'''
    ) -join "`n"
    $c04RefYaml = $c04OrphanYaml.Replace(
        "        '200':`n          description: OK",
        "        '200':`n          description: OK`n        default:`n          `$ref: '#/components/responses/Problem'"
    )

    Invoke-T491Check 'C04: orphan unreferenced components.responses.Problem does NOT satisfy hasRfc9457' {
        Write-T491Text (Join-Path $c04Dir 'contracts/openapi.yaml') ($c04OrphanYaml + "`n")
        $res = Invoke-DfContractAudit -ProjectRoot $c04Dir -Strict
        return ($res.hasRfc9457 -eq $false -and $res.status -ceq 'fail' -and
            (@($res.findings | ForEach-Object { [string]$_.code }) -ccontains 'CONTRACT_RFC9457_MISSING'))
    }

    Invoke-T491Check 'C04: operation $ref to #/components/responses/Problem passes hasRfc9457' {
        Write-T491Text (Join-Path $c04Dir 'contracts/openapi.yaml') ($c04RefYaml + "`n")
        $res = Invoke-DfContractAudit -ProjectRoot $c04Dir -Strict
        return ($res.hasRfc9457 -eq $true -and $res.status -ceq 'pass' -and $res.errorCount -eq 0)
    }

    # ---- C05: lifecycle gateProfile / requiredGates ----
    $c05Dir = Join-Path $fixtureRoot 'c05-lifecycle'
    Invoke-T491Check 'C05: client gateProfile requires G9 for RELEASED and G10 for HANDED_OVER' {
        New-T491LifecycleState -Dir $c05Dir -State 'UAT' -GateProfile 'client' -RequiredGates @('G4', 'G7', 'G9', 'G10')
        $rel = Get-DfLifecycleStatus -ProjectRoot $c05Dir -TargetState 'RELEASED'
        New-T491LifecycleState -Dir $c05Dir -State 'RELEASED' -GateProfile 'client' -RequiredGates @('G4', 'G7', 'G9', 'G10')
        $hand = Get-DfLifecycleStatus -ProjectRoot $c05Dir -TargetState 'HANDED_OVER'
        return ($rel.status -ceq 'fail' -and $rel.requiredHumanGate -ceq 'G9' -and $rel.authorized -eq $false -and
            $hand.status -ceq 'fail' -and $hand.requiredHumanGate -ceq 'G10' -and $hand.authorized -eq $false)
    }

    Invoke-T491Check 'C05: internal gateProfile and legacy lifecycle-state without gate fields remain compatible' {
        New-T491LifecycleState -Dir $c05Dir -State 'RELEASED' -GateProfile 'internal' -RequiredGates @('G4', 'G7', 'G6')
        $internal = Get-DfLifecycleStatus -ProjectRoot $c05Dir
        New-T491LifecycleState -Dir $c05Dir -State 'SPEC_READY' -IncludeGateFields $false
        $legacy = Get-DfLifecycleStatus -ProjectRoot $c05Dir
        return ($internal.status -ceq 'pass' -and $legacy.status -ceq 'pass')
    }

    Invoke-T491Check 'C05: malformed gateProfile or requiredGates fail closed' {
        New-T491LifecycleState -Dir $c05Dir -State 'SPEC_READY' -GateProfile 'bogus-profile' -RequiredGates @('G4', 'G7', 'G6')
        $badProfile = Get-DfLifecycleStatus -ProjectRoot $c05Dir
        New-T491LifecycleState -Dir $c05Dir -State 'SPEC_READY' -GateProfile 'client' -RequiredGates @()
        $emptyGates = Get-DfLifecycleStatus -ProjectRoot $c05Dir
        Write-T491Text (Join-Path $c05Dir 'plan/lifecycle-state.json') ('{"schemaVersion":1,"currentState":"SPEC_READY","riskProfile":"Full","gateProfile":"client","requiredGates":"G4,G7,G9,G10","humanOverrides":[]}' + "`n")
        $stringGates = Get-DfLifecycleStatus -ProjectRoot $c05Dir
        return ($badProfile.status -ceq 'fail' -and $emptyGates.status -ceq 'fail' -and $stringGates.status -ceq 'fail')
    }

    # ---- C06, C07, C08: factory scaffolded templates ----
    $webApiProj = New-DfProject -ControlPlaneRoot $V2Root -Name 't491-webapi' -Destination $fixtureRoot -Profiles @('ts-web', 'py-api') -Tier 'C2' -RiskProfile 'Standard'
    $appPyPath = Join-Path $webApiProj.targetDir 'src/app.py'
    $openapiPath = Join-Path $webApiProj.targetDir 'contracts/openapi.yaml'

    Invoke-T491Check 'C06: py-api src/app.py uses sqlite3 instead of RAM-only _REQUESTS' {
        $appPy = [IO.File]::ReadAllText($appPyPath, $utf8)
        return ($appPy.Contains('import sqlite3') -and -not $appPy.Contains('_REQUESTS'))
    }

    Invoke-T491Check 'C06: openapi.yaml refs #/components/responses/Problem on /health and documents /api/requests and export' {
        $yaml = [IO.File]::ReadAllText($openapiPath, $utf8)
        return ($yaml.Contains('  /health:') -and
            $yaml -match '(?s)  /health:.*?\$ref:\s*''#/components/responses/Problem''' -and
            $yaml.Contains('  /api/requests:') -and
            $yaml.Contains('  /api/requests/export:'))
    }

    Invoke-T491Check 'C07: rust-service, docker-infra, db-stack emit real test files and Cargo.lock' {
        $stacks = @(
            @{ Profile = 'rust-service'; Files = @('tests/health.rs', 'Cargo.lock'); TestId = 'tests/health.rs' },
            @{ Profile = 'docker-infra'; Files = @('tests/test_compose.ps1'); TestId = 'tests/test_compose.ps1' },
            @{ Profile = 'db-stack'; Files = @('tests/test_data_compose.ps1'); TestId = 'tests/test_data_compose.ps1' }
        )
        $ok = $true
        foreach ($stack in $stacks) {
            $proj = New-DfProject -ControlPlaneRoot $V2Root -Name ('t491-' + $stack.Profile) -Destination $fixtureRoot -Profiles @($stack.Profile) -Tier 'C2' -RiskProfile 'Standard'
            foreach ($rel in $stack.Files) {
                $full = Join-Path $proj.targetDir $rel
                if (-not [IO.File]::Exists($full)) { $ok = $false; continue }
                if ([string]::IsNullOrWhiteSpace([IO.File]::ReadAllText($full, $utf8))) { $ok = $false }
            }
            $tracePath = Join-Path $proj.targetDir 'plan/traceability.csv'
            if (-not [IO.File]::Exists($tracePath)) { $ok = $false; continue }
            $rows = @(Import-Csv -LiteralPath $tracePath)
            $testIds = @($rows | ForEach-Object { [string]$_.test_id })
            if ($testIds -cnotcontains $stack.TestId) { $ok = $false }
            $shellCmds = @($testIds | Where-Object {
                $_ -match '\s' -or $_ -cmatch '--' -or $_ -match '^(?:cargo|docker|pwsh|powershell|sh|bash|uv|pytest|go)\b'
            })
            if ($shellCmds.Count -gt 0) { $ok = $false }
        }
        return $ok
    }

    Invoke-T491Check 'C08: export_requests neutralizes leading =, +, -, @, tab, CR with single quote prefix' {
        $appPy = [IO.File]::ReadAllText($appPyPath, $utf8)
        $staticOk = ($appPy.Contains('def _csv_safe(') -and
            $appPy.Contains('def export_requests(') -and
            $appPy.Contains('_csv_safe(') -and
            $appPy.Contains('\t') -and $appPy.Contains('\r') -and
            $appPy.Contains('=') -and $appPy.Contains('+') -and $appPy.Contains('-') -and $appPy.Contains('@'))
        $pyCmd = Get-Command python -CommandType Application -ErrorAction SilentlyContinue | Where-Object { $_.Source -notmatch 'WindowsApps[\\/]python(\.exe)?$' } | Select-Object -First 1
        if ($null -eq $pyCmd) {
            return $staticOk
        }
        $pyScript = Join-Path $fixtureRoot 'c08-export-check.py'
        $pyCode = @'
import sys, types, importlib.util
fastapi = types.ModuleType('fastapi')
class FastAPI:
    def get(self, *a, **k): return lambda fn: fn
    def post(self, *a, **k): return lambda fn: fn
class HTTPException(Exception):
    def __init__(self, status_code=None, detail=None):
        super().__init__(detail)
        self.status_code = status_code
        self.detail = detail
class Response:
    def __init__(self, content='', media_type=None):
        self.content = content
        self.media_type = media_type
def Header(default=None, alias=None): return default
fastapi.FastAPI = FastAPI
fastapi.HTTPException = HTTPException
fastapi.Response = Response
fastapi.Header = Header
sys.modules['fastapi'] = fastapi
pyd = types.ModuleType('pydantic')
class BaseModel: pass
pyd.BaseModel = BaseModel
sys.modules['pydantic'] = pyd
spec = importlib.util.spec_from_file_location('df_c08_app', sys.argv[1])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
values = ['=1+1', '+1+1', '-1-1', '@SUM(A1)', '\tleading-tab', '\rleading-cr', 'Заявка Альфа']
mod.list_requests = lambda x_org_id=None, date_from=None, date_to=None: {
    'org_id': x_org_id,
    'items': [{'id': 'req-%d' % (i + 1), 'org_id': x_org_id, 'title': v,
               'amount': 1.0, 'created_date': '2026-12-10'} for i, v in enumerate(values)]
}
out = mod.export_requests(x_org_id='org-a').content
for token in ["'=1+1", "'+1+1", "'-1-1", "'@SUM(A1)", "'\tleading-tab", "'\rleading-cr"]:
    if token not in out:
        raise SystemExit('MISSING_NEUTRALIZED:' + repr(token))
if 'Заявка Альфа' not in out or "'Заявка Альфа" in out:
    raise SystemExit('PLAIN_STRING_CORRUPTED')
print('C08_PYTHON_OK')
'@
        Write-T491Text $pyScript $pyCode
        $pyOutput = (& $pyCmd.Source $pyScript $appPyPath 2>&1 | Out-String)
        return ($staticOk -and $LASTEXITCODE -eq 0 -and $pyOutput.Contains('C08_PYTHON_OK'))
    }

    # ---- C09: dna-compiler.mjs / icons.mjs explicit failures ----
    $minRoot = Join-Path $fixtureRoot 'c09-min-cp'
    [void][IO.Directory]::CreateDirectory((Join-Path $minRoot 'config'))
    [IO.File]::Copy((Join-Path $V2Root 'config/project-profiles.json'), (Join-Path $minRoot 'config/project-profiles.json'))
    $dryArgs = @{
        ControlPlaneRoot = $minRoot
        Name             = 'c09-dry'
        Destination      = $fixtureRoot
        Profiles         = @('ts-web')
        RiskProfile      = 'Lite'
        DryRun           = $true
    }

    Invoke-T491Check 'C09: missing dna-compiler.mjs throws FACTORY_DNA_COMPILER_UNAVAILABLE' {
        $err = ''
        try { $null = New-DfProject @dryArgs } catch { $err = $_.Exception.Message }
        return $err.Contains('FACTORY_DNA_COMPILER_UNAVAILABLE')
    }

    Invoke-T491Check 'C09: missing icons.mjs throws FACTORY_ICONS_UNAVAILABLE' {
        $dsDir = Join-Path $minRoot 'control-center/design-system'
        if (Test-Path -LiteralPath $dsDir) { Remove-Item -LiteralPath $dsDir -Recurse -Force }
        Copy-Item -LiteralPath (Join-Path $V2Root 'control-center/design-system') -Destination $dsDir -Recurse -Force
        $iconsTarget = Join-Path $dsDir 'icons.mjs'
        if (Test-Path -LiteralPath $iconsTarget) { Remove-Item -LiteralPath $iconsTarget -Force }
        $err = ''
        try { $null = New-DfProject @dryArgs } catch { $err = $_.Exception.Message }
        $hasNode = $null -ne (Get-Command node -CommandType Application -ErrorAction SilentlyContinue)
        if ($hasNode) {
            return $err.Contains('FACTORY_ICONS_UNAVAILABLE')
        }
        return ($err.Contains('FACTORY_ICONS_UNAVAILABLE') -or $err.Contains('FACTORY_DNA_COMPILER_UNAVAILABLE'))
    }

    # ---- HND-01: Assert-HandoverLocalPath reparse points and git-tree nested package.json ----
    $hndDir = Join-Path $fixtureRoot 'hnd01'
    [void][IO.Directory]::CreateDirectory($hndDir)
    Invoke-T491Check 'HND-01: Assert-HandoverLocalPath rejects junction/symlink (skips if OS denies creation)' {
        $targetDir = Join-Path $hndDir 'link-target'
        $linkPath = Join-Path $hndDir 'link-reparse'
        [void][IO.Directory]::CreateDirectory($targetDir)
        $created = $false
        try {
            if ($IsWindows) {
                $null = New-Item -ItemType Junction -Path $linkPath -Target $targetDir -ErrorAction Stop
            } else {
                $null = [IO.Directory]::CreateSymbolicLink($linkPath, $targetDir)
            }
            $created = [IO.Directory]::Exists($linkPath)
        } catch {
            $created = $false
        }
        if (-not $created) {
            Write-Host 'SKIP: HND-01 reparse point creation denied by OS'
            return $true
        }
        $global:T491LinkPath = $linkPath
        $rejected = $false
        try {
            & $handoverMod { Assert-HandoverLocalPath -Path $global:T491LinkPath -MustExist $false }
        } catch {
            $rejected = ($_.Exception.Message -ceq 'KB2_INVALID_PATH')
        }
        return $rejected
    }

    Invoke-T491Check 'HND-01: git-tree SBOM finds nested package.json in a temp git repo' {
        $repo = Join-Path $hndDir 'nested-pkg-repo'
        $nested = Join-Path $repo 'apps/web'
        [void][IO.Directory]::CreateDirectory($nested)
        Write-T491Text (Join-Path $nested 'package.json') ('{"name":"nested-web","version":"1.0.0"}' + "`n")
        New-T491GitRepo -Dir $repo -EmptyCfg $emptyCfg
        $null = Invoke-T491Git -Dir $repo -Args @('add', 'apps/web/package.json') -EmptyCfg $emptyCfg
        $null = Invoke-T491Git -Dir $repo -Args @('commit', '-m', 'add nested package.json') -EmptyCfg $emptyCfg
        $sha = Invoke-T491Git -Dir $repo -Args @('rev-parse', 'HEAD') -EmptyCfg $emptyCfg
        $global:T491Repo = $repo
        $global:T491Sha = $sha
        $relFound = & $handoverMod {
            $res = Get-HandoverGitTreeCandidates -SourceRoot $global:T491Repo -CommitSha $global:T491Sha -DeliveryMode 'SaaS' -MaxFileBytes 10485760
            @($res.snapshotItems | Where-Object { $_['rel'] -ceq 'apps/web/package.json' }).Count
        }
        $snapDir = Join-Path $hndDir 'snapshot-meta'
        $global:T491SnapDir = $snapDir
        & $handoverMod {
            $res = Get-HandoverGitTreeCandidates -SourceRoot $global:T491Repo -CommitSha $global:T491Sha -DeliveryMode 'SaaS' -MaxFileBytes 10485760
            Export-HandoverGitSnapshotMetadata -WorkingDirectory $global:T491Repo -SnapshotItems $res.snapshotItems -SnapshotDir $global:T491SnapDir
        }
        return ($relFound -eq 1 -and [IO.File]::Exists((Join-Path $snapDir 'apps/web/package.json')))
    }

    # ---- KBI-01: CR-only stream\r PDF and malformed multi-filter stream fail closed ----
    $kbiDir = Join-Path $fixtureRoot 'kbi01'
    [void][IO.Directory]::CreateDirectory($kbiDir)
    $mem = [IO.MemoryStream]::new()
    $zw = [IO.Compression.ZLibStream]::new($mem, [IO.Compression.CompressionMode]::Compress, $true)
    $jsPayload = $latin1.GetBytes('<< /JavaScript (app.alert(1)) >>')
    $zw.Write($jsPayload, 0, $jsPayload.Length)
    $zw.Dispose()
    $compressed = $mem.ToArray()
    $mem.Dispose()
    $crPdfBytes = [byte[]](@(
        [Text.Encoding]::ASCII.GetBytes("%PDF-1.4`n1 0 obj << /Filter /FlateDecode /Length 64 >>`nstream`r")
    ) + $compressed + @(
        [Text.Encoding]::ASCII.GetBytes("`rendstream`nendobj`nBT (Clean Guide) Tj ET`n%%EOF`n")
    ))
    $crPdf = Join-Path $kbiDir 'cr-only-stream.pdf'
    [IO.File]::WriteAllBytes($crPdf, $crPdfBytes)
    $multiPdf = Join-Path $kbiDir 'malformed-multifilter.pdf'
    Write-T491Text $multiPdf (
        "%PDF-1.4`n1 0 obj << /Filter [/FlateDecode /ASCIIHexDecode] /Length 12 >>`nstream`n" +
        'zzzzzzzzzzzz' + "`nendstream`nendobj`nBT (Clean Guide) Tj ET`n%%EOF`n"
    )

    Invoke-T491Check 'KBI-01: CR-only stream\r PDF with /JavaScript inside stream fails closed' {
        $err = ''
        try { $null = Invoke-KbSafeIngest -ProjectRoot $kbiDir -Path $crPdf -DryRun } catch { $err = $_.Exception.Message }
        return (-not [string]::IsNullOrWhiteSpace($err) -and $err -like 'KB_INGEST_*')
    }

    Invoke-T491Check 'KBI-01: malformed multi-filter PDF stream fails closed' {
        $err = ''
        try { $null = Invoke-KbSafeIngest -ProjectRoot $kbiDir -Path $multiPdf -DryRun } catch { $err = $_.Exception.Message }
        return (-not [string]::IsNullOrWhiteSpace($err) -and $err -like 'KB_INGEST_*')
    }

    # ---- Architecture guard: <= 1500 LOC ----
    Invoke-T491Check 'ARCH: ProjectHandover.psm1, SpecEngine.psm1, ProjectFactory.psm1 each <= 1500 lines' {
        foreach ($rel in @('scripts/lib/ProjectHandover.psm1', 'scripts/lib/SpecEngine.psm1', 'scripts/lib/ProjectFactory.psm1')) {
            $full = Join-Path $V2Root $rel
            if (-not [IO.File]::Exists($full)) { return $false }
            if ([IO.File]::ReadAllLines($full).Length -gt 1500) { return $false }
        }
        return $true
    }
} finally {
    $ownerKey.Dispose()
    $customerKey.Dispose()
    if ([IO.Directory]::Exists($fixtureRoot)) {
        try { Remove-Item -LiteralPath $fixtureRoot -Recurse -Force -ErrorAction Stop } catch { Write-Warning ("Fixture cleanup failed: " + $_.Exception.Message) }
    }
    Write-Host "SUMMARY: passed=$script:T491Passed failed=$script:T491Failed"
    if ($script:T491Failed -gt 0) { exit 1 }
    exit 0
}
