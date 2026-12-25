#Requires -Version 7.6
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

$repoRoot = Split-Path -Parent $PSScriptRoot
$dfPath = Join-Path $repoRoot 'scripts/df.ps1'
Import-Module (Join-Path $repoRoot 'scripts/lib/TemplateFeedback.psm1') -Force
Import-Module (Join-Path $repoRoot 'scripts/lib/StudioSigning.psm1') -Force

$utf8 = [Text.UTF8Encoding]::new($false, $true)
$passed = 0

function Assert-That([bool]$Condition, [string]$Name) {
    if (-not $Condition) { throw "ASSERT_FAILED:$Name" }
    $script:passed++
    Write-Output "PASS: $Name"
}

function Assert-ThrowsCode {
    param(
        [Parameter(Mandatory)][scriptblock]$Action,
        [Parameter(Mandatory)][string]$ExpectedCode,
        [Parameter(Mandatory)][string]$Name
    )
    $caught = ''
    try {
        & $Action | Out-Null
    } catch {
        $caught = $_.Exception.Message
    }
    Assert-That ($caught.Contains($ExpectedCode)) "$Name ($ExpectedCode)"
}

function Invoke-DfCli {
    param([Parameter(Mandatory)][string[]]$Arguments)
    $pwsh = (Get-Process -Id $PID).Path
    $psi = [Diagnostics.ProcessStartInfo]::new($pwsh)
    $psi.UseShellExecute = $false
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.StandardOutputEncoding = $utf8
    $psi.StandardErrorEncoding = $utf8
    foreach ($a in (@('-NoLogo', '-NoProfile', '-NonInteractive', '-File', $dfPath) + $Arguments)) {
        $psi.ArgumentList.Add($a)
    }
    $p = [Diagnostics.Process]::Start($psi)
    try {
        $stdout = $p.StandardOutput.ReadToEnd()
        $stderr = $p.StandardError.ReadToEnd()
        $p.WaitForExit()
        return [pscustomobject]@{
            ExitCode = $p.ExitCode
            StdOut   = $stdout
            StdErr   = $stderr
        }
    } finally {
        $p.Dispose()
    }
}

$scratchRoot = Join-Path ([IO.Path]::GetTempPath()) ('df-tpl-fb-' + [guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($scratchRoot)

try {
    $tplRoot = Join-Path $scratchRoot 'canonical-template'
    $copyDiskA = Join-Path $scratchRoot 'disk-a-project'
    $copyOfflineB = Join-Path $scratchRoot 'offline-b-project'
    $existingDir = Join-Path $scratchRoot 'existing-workspace'
    $scaffoldDest = Join-Path $scratchRoot 'scaffolds'
    $bundleZip = Join-Path $scratchRoot 'portable-improvements.zip'
    $signedZip = Join-Path $scratchRoot 'signed-improvements.zip'
    $keyDir = Join-Path $scratchRoot 'release-keys'

    # 1. Seed a lightweight canonical template folder
    [void][IO.Directory]::CreateDirectory((Join-Path $tplRoot 'scripts'))
    [void][IO.Directory]::CreateDirectory((Join-Path $tplRoot 'config'))
    [IO.File]::Copy((Join-Path $repoRoot 'config/template-feedback.json'), (Join-Path $tplRoot 'config/template-feedback.json'))
    [IO.File]::Copy((Join-Path $repoRoot 'AGENTS.md'), (Join-Path $tplRoot 'AGENTS.md'))
    [IO.File]::WriteAllText((Join-Path $tplRoot 'scripts/helper.ps1'), "Write-Output 'v1'`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $tplRoot 'scripts/shared.ps1'), "Write-Output 'shared-v1'`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $tplRoot 'scripts/df.ps1'), "`$cliVersion = '1.0.0-v3.21'`n", $utf8)

    # 2. Black-box df template clone -InitGit -LinkTemplate creates isolated copy with origin stamp + journal
    $cloneRes = Invoke-DfCli -Arguments @('template', 'clone', '-ProjectRoot', $tplRoot, '-Destination', $copyDiskA, '-InitGit', '-LinkTemplate', '-Json')
    Assert-That ($cloneRes.ExitCode -eq 0) 'df template clone -InitGit -LinkTemplate exits 0'
    Assert-That (!(Test-Path -LiteralPath (Join-Path $copyDiskA '.df-temp-owner')) -and
        !@(Get-ChildItem -LiteralPath (Split-Path -Parent $copyDiskA) -Directory -Filter 'df-clone-*').Count) 'Template clone publishes no staging directories or ownership metadata'
    $cloneObj = $cloneRes.StdOut | ConvertFrom-Json
    $originFile = Join-Path $copyDiskA '.df-template-origin.json'
    $journalFile = Join-Path $copyDiskA 'TEMPLATE-IMPROVEMENTS.md'
    $etalonFile = Join-Path $copyDiskA '.etalon.json'
    Assert-That (
        $cloneObj.status -ceq 'cloned' -and
        $cloneObj.templateVersion -ceq '1.0.0-v3.21' -and
        (Test-Path -LiteralPath $originFile -PathType Leaf) -and
        (Test-Path -LiteralPath $journalFile -PathType Leaf) -and
        (Test-Path -LiteralPath $etalonFile -PathType Leaf)
    ) 'clone stamps .df-template-origin.json, TEMPLATE-IMPROVEMENTS.md, and .etalon.json'

    # 3. df template stamp -FromCurrent works on existing folder
    [void][IO.Directory]::CreateDirectory((Join-Path $existingDir 'scripts'))
    [IO.File]::WriteAllText((Join-Path $existingDir 'scripts/tool.ps1'), "# tool`n", $utf8)
    $stampObj = Set-DfTemplateOriginStamp -ProjectRoot $existingDir -FromCurrent
    Assert-That ($stampObj.status -ceq 'stamped' -and (Test-Path -LiteralPath (Join-Path $existingDir '.df-template-origin.json'))) 'Set-DfTemplateOriginStamp initializes .df-template-origin.json on existing folder'

    # 4. Product code edits stay ignored while managed template edits trigger Get-DfTemplateDrift
    [void][IO.Directory]::CreateDirectory((Join-Path $copyDiskA 'src'))
    [IO.File]::WriteAllText((Join-Path $copyDiskA 'src/app.ts'), "export const ok = true;`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $copyDiskA 'scripts/helper.ps1'), "Write-Output 'v2-improved'`n", $utf8)

    $diffObj = Get-DfTemplateDrift -ProjectRoot $copyDiskA
    Assert-That (
        $diffObj.status -ceq 'drift_detected' -and
        $diffObj.driftCount -eq 1 -and
        (@($diffObj.modifiedFiles) -ccontains 'scripts/helper.ps1') -and
        (@($diffObj.addedManagedFiles) -cnotcontains 'src/app.ts')
    ) 'Get-DfTemplateDrift detects managed template drift and ignores product src/ files'

    # 5. Fast fail-closed sanitizer assertions
    Assert-ThrowsCode { New-DfTemplateImprovement -ProjectRoot $copyDiskA -Title 'bad' -Category 'bugfix' -Problem ('ghp' + '_1234567890abcdefghij123456') -Solution 'fix' -Files @('scripts/helper.ps1') } 'TEMPLATE_FEEDBACK_SECRET_DETECTED' 'Sanitizer blocks secrets'
    Assert-ThrowsCode { New-DfTemplateImprovement -ProjectRoot $copyDiskA -Title 'bad' -Category 'bugfix' -Problem 'C:\Users\alice\repo leaked' -Solution 'fix' -Files @('scripts/helper.ps1') } 'TEMPLATE_FEEDBACK_HOST_PATH_LEAK' 'Sanitizer blocks host paths'
    Assert-ThrowsCode { New-DfTemplateImprovement -ProjectRoot $copyDiskA -Title 'bad' -Category 'bugfix' -Problem 'contact dev@company-private.org' -Solution 'fix' -Files @('scripts/helper.ps1') } 'TEMPLATE_FEEDBACK_EMAIL_LEAK' 'Sanitizer blocks personal emails'
    Assert-ThrowsCode { New-DfTemplateImprovement -ProjectRoot $copyDiskA -Title 'bad' -Category 'bugfix' -Problem 'app logic' -Solution 'app fix' -Files @('src/app.ts') } 'TEMPLATE_FEEDBACK_OUT_OF_SCOPE_PATH' 'Sanitizer blocks product code paths'
    Assert-ThrowsCode { Publish-DfTemplateFeedback -ProjectRoot $copyDiskA -TemplateRoot '\\fileserver\share\template' } 'TEMPLATE_PATH_UNC_OR_DEVICE' 'Push rejects UNC paths'

    # 6. Black-box capture -IncludePatch writes TEMPLATE-IMPROVEMENTS.md + outbox JSON with clean LF diff
    $capRes = Invoke-DfCli -Arguments @('template', 'capture', '-ProjectRoot', $copyDiskA, '-Title', 'Improve helper greeting', '-Category', 'feature', '-Severity', 'p1', '-Problem', 'v1 greeting output lacked explicit suffix', '-Solution', 'Update helper output to v2-improved', '-Verification', 'Run helper.ps1;Check exit 0', '-IncludePatch', '-Json')
    $capObj = $capRes.StdOut | ConvertFrom-Json
    $journalRaw = [IO.File]::ReadAllText($journalFile, $utf8)
    $outboxRaw = [IO.File]::ReadAllText($capObj.outboxPath, $utf8)
    $outboxObj = $outboxRaw | ConvertFrom-Json
    Assert-That (
        $capRes.ExitCode -eq 0 -and
        $capObj.status -ceq 'captured' -and
        $capObj.id -match '^IMP-\d{8}-[a-f0-9]{8}$' -and
        $outboxObj.sanitizedPatch.Contains('a/scripts/helper.ps1') -and
        $outboxObj.sanitizedPatch.Contains('v2-improved') -and
        $journalRaw.Contains($capObj.id) -and
        (-not $journalRaw.Contains("`r")) -and
        (-not $outboxRaw.Contains("`r"))
    ) 'df template capture -IncludePatch emits sanitized LF JSON outbox and updates TEMPLATE-IMPROVEMENTS.md'

    # 7. Hybrid Push (direct) + Idempotent deduplication
    $push1Obj = Publish-DfTemplateFeedback -ProjectRoot $copyDiskA
    $push2Obj = Publish-DfTemplateFeedback -ProjectRoot $copyDiskA -Id $capObj.id
    Assert-That (
        $push1Obj.pushedCount -eq 1 -and
        ($push1Obj.pushedIds -ccontains $capObj.id) -and
        $push2Obj.pushedCount -eq 0 -and
        ($push2Obj.skippedDuplicates -ccontains $capObj.id)
    ) 'Publish-DfTemplateFeedback delivers directly via .etalon.json and deduplicates repeat pushes'

    # 8. Cross-machine Export -> Inbox Import + Zip-Slip + Signed ECDSA P-256 verification
    $null = Copy-DfTemplateClone -SourceRoot $tplRoot -Destination $copyOfflineB -InitGit
    [IO.File]::WriteAllText((Join-Path $copyOfflineB 'scripts/helper.ps1'), "Write-Output 'v3-offline'`n", $utf8)
    $capB = New-DfTemplateImprovement -ProjectRoot $copyOfflineB -Title 'Offline helper boost' -Category 'performance' -Problem 'Offline scenario needs faster v3 helper' -Solution 'Emit v3-offline cleanly' -IncludePatch
    $expObj = Export-DfTemplateFeedbackBundle -ProjectRoot $copyOfflineB -OutPath $bundleZip
    Assert-That (
        $expObj.status -ceq 'exported' -and
        $expObj.itemCount -eq 1 -and
        (Test-Path -LiteralPath $bundleZip -PathType Leaf) -and
        (Test-Path -LiteralPath "$bundleZip.sha256.json" -PathType Leaf)
    ) 'Export-DfTemplateFeedbackBundle packages offline bundle + sha256 sidecar'

    # Unsigned bundle fails closed when RequirePinnedKey is requested
    Assert-ThrowsCode { Import-DfTemplateFeedbackBundle -TemplateRoot $tplRoot -BundlePath $bundleZip -RequirePinnedKey } 'TEMPLATE_BUNDLE_SIGNATURE_MISSING' 'Import rejects unsigned bundle when RequirePinnedKey enabled'

    # Zip-slip malicious archive is rejected fail-closed
    $evilZip = Join-Path $scratchRoot 'evil-slip.zip'
    $z = [IO.Compression.ZipFile]::Open($evilZip, [IO.Compression.ZipArchiveMode]::Create)
    $ze = $z.CreateEntry('../outside.txt')
    $zs = $ze.Open()
    $zb = $utf8.GetBytes('slip')
    $zs.Write($zb, 0, $zb.Length)
    $zs.Dispose()
    $z.Dispose()
    $evilHash = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([IO.File]::ReadAllBytes($evilZip))).ToLowerInvariant()
    [IO.File]::WriteAllText("$evilZip.sha256.json", (@{ sha256 = $evilHash } | ConvertTo-Json), $utf8)
    Assert-ThrowsCode { Import-DfTemplateFeedbackBundle -TemplateRoot $tplRoot -BundlePath $evilZip } 'TEMPLATE_ZIP_SLIP' 'Import rejects zip-slip paths fail-closed'

    $impObj = Import-DfTemplateFeedbackBundle -TemplateRoot $tplRoot -BundlePath $bundleZip
    Assert-That ($impObj.importedCount -eq 1 -and ($impObj.importedIds -ccontains $capB.id) -and $impObj.signatureTrust -ceq 'UNSIGNED') 'Import accepts verified unsigned bundle cleanly'

    # Signed ECDSA P-256 export -> pinned import (via df.ps1 CLI) + bad fingerprint refusal
    $keys = New-DfSigningKeyPair -OutDir $keyDir -KeyId 'tpl-test'
    [IO.File]::WriteAllText((Join-Path $copyOfflineB 'scripts/shared.ps1'), "Write-Output 'shared-local-fix'`n", $utf8)
    $capSigned = New-DfTemplateImprovement -ProjectRoot $copyOfflineB -Title 'Signed shared fix' -Category 'security' -Severity 'p1' -Problem 'Need signed cross-PC transfer' -Solution 'Add ECDSA signature on export' -Files @('scripts/shared.ps1') -IncludePatch
    $expSignedRes = Invoke-DfCli -Arguments @('template', 'export', '-ProjectRoot', $copyOfflineB, '-OutPath', $signedZip, '-SigningKeyPath', $keys.privateKeyPath, '-Signer', 'g0ldenc0de2027', '-Json')
    $expSignedObj = $expSignedRes.StdOut | ConvertFrom-Json
    Assert-That ($expSignedRes.ExitCode -eq 0 -and $expSignedObj.signed -and (Test-Path -LiteralPath "$signedZip.sig.json")) 'df template export -SigningKeyPath creates detached ECDSA P-256 .sig.json'

    $badFp = '0' * 64
    Assert-ThrowsCode { Import-DfTemplateFeedbackBundle -TemplateRoot $tplRoot -BundlePath $signedZip -ExpectedKeyFingerprint $badFp -RequirePinnedKey } 'SIGNING_FINGERPRINT_MISMATCH' 'Import rejects mismatched pinned key fingerprint'

    $impSignedRes = Invoke-DfCli -Arguments @('template', 'inbox', 'import', '-ProjectRoot', $tplRoot, '-BundlePath', $signedZip, '-PublicKeyPath', $keys.publicKeyPath, '-ExpectedKeyFingerprint', $keys.keyFingerprintSha256, '-RequirePinnedKey', '-Json')
    $impSignedObj = $impSignedRes.StdOut | ConvertFrom-Json
    Assert-That ($impSignedRes.ExitCode -eq 0 -and $impSignedObj.signatureTrust -ceq 'PINNED_TRUSTED' -and ($impSignedObj.importedIds -ccontains $capSigned.id)) 'df template inbox import verifies ECDSA signature with PINNED_TRUSTED'

    # 9. Inbox triage: list, validate, accept (writes task-brief.md), reject (requires reason)
    $listRes = Get-DfTemplateInbox -TemplateRoot $tplRoot -Action 'list'
    $valRes = Get-DfTemplateInbox -TemplateRoot $tplRoot -Action 'validate' -Id $capObj.id
    $accRes = Approve-DfTemplateInboxItem -TemplateRoot $tplRoot -Id $capObj.id -TaskId 'T-999'
    Assert-ThrowsCode { Deny-DfTemplateInboxItem -TemplateRoot $tplRoot -Id $capB.id -Reason '   ' } 'TEMPLATE_INBOX_REJECT_REASON_REQUIRED' 'Reject requires non-empty reason'
    $rejOk = Deny-DfTemplateInboxItem -TemplateRoot $tplRoot -Id $capB.id -Reason 'Superseded by T-999'
    Assert-That (
        $listRes.counts.pending -eq 3 -and
        $valRes.status -ceq 'valid' -and
        $accRes.status -ceq 'accepted' -and
        (Test-Path -LiteralPath $accRes.taskBriefPath -PathType Leaf) -and
        ([IO.File]::ReadAllText($accRes.taskBriefPath, $utf8).Contains('T-999')) -and
        $rejOk.status -ceq 'rejected'
    ) 'Inbox triage list/validate/accept/reject works fail-closed'

    # 10. T-267 Bidirectional check-updates, upgrade (preserves localOnlyModified + adds new + updates fastForward), conflict fail-closed, & rollback
    [IO.File]::WriteAllText((Join-Path $tplRoot 'scripts/df.ps1'), "`$cliVersion = '1.0.0-v3.99'`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $tplRoot 'scripts/shared.ps1'), "Write-Output 'shared-v2-upstream'`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $tplRoot 'scripts/new-feature.ps1'), "Write-Output 'new-in-v3.99'`n", $utf8)

    $chkRes = Invoke-DfCli -Arguments @('template', 'check-updates', '-ProjectRoot', $copyDiskA, '-Json')
    $chkObj = $chkRes.StdOut | ConvertFrom-Json
    Assert-That (
        $chkRes.ExitCode -eq 0 -and
        $chkObj.status -ceq 'updates_available' -and
        -not $chkObj.hasConflicts -and
        (@($chkObj.fastForward) -ccontains 'scripts/shared.ps1') -and
        (@($chkObj.newInTemplate) -ccontains 'scripts/new-feature.ps1') -and
        (@($chkObj.localOnlyModified) -ccontains 'scripts/helper.ps1')
    ) 'df template check-updates classifies fastForward, newInTemplate, and localOnlyModified accurately'

    $upgRes = Invoke-DfCli -Arguments @('template', 'upgrade', '-ProjectRoot', $copyDiskA, '-Json')
    $upgObj = $upgRes.StdOut | ConvertFrom-Json
    $afterDiff = Get-DfTemplateDrift -ProjectRoot $copyDiskA
    Assert-That (
        $upgRes.ExitCode -eq 0 -and
        $upgObj.status -ceq 'upgraded' -and
        $upgObj.toVersion -ceq '1.0.0-v3.99' -and
        $upgObj.backupId -match '^UPG-\d{8}-\d{6}-[a-f0-9]{4}$' -and
        ([IO.File]::ReadAllText((Join-Path $copyDiskA 'scripts/shared.ps1'), $utf8).Contains('shared-v2-upstream')) -and
        (Test-Path -LiteralPath (Join-Path $copyDiskA 'scripts/new-feature.ps1') -PathType Leaf) -and
        ([IO.File]::ReadAllText((Join-Path $copyDiskA 'scripts/helper.ps1'), $utf8).Contains('v2-improved')) -and
        (@($afterDiff.modifiedFiles) -ccontains 'scripts/helper.ps1')
    ) 'df template upgrade updates fastForward, adds new files, creates rollback backup, and preserves localOnlyModified'

    # Rollback restores overwritten files, deletes added files, and restores base version in .df-template-origin.json
    $rbRes = Invoke-DfCli -Arguments @('template', 'rollback', '-ProjectRoot', $copyDiskA, '-BackupId', $upgObj.backupId, '-Json')
    $rbObj = $rbRes.StdOut | ConvertFrom-Json
    Assert-That (
        $rbRes.ExitCode -eq 0 -and
        $rbObj.status -ceq 'rolled_back' -and
        $rbObj.restoredVersion -ceq '1.0.0-v3.21' -and
        ([IO.File]::ReadAllText((Join-Path $copyDiskA 'scripts/shared.ps1'), $utf8).Contains('shared-v1')) -and
        (-not (Test-Path -LiteralPath (Join-Path $copyDiskA 'scripts/new-feature.ps1')))
    ) 'df template rollback restores prior template snapshot cleanly'

    # B01 (T-408): Rollback refuses to overwrite local post-upgrade edits to upgraded OR newly-added files
    $upg2 = Invoke-DfTemplateUpgrade -ProjectRoot $copyDiskA
    [IO.File]::WriteAllText((Join-Path $copyDiskA 'scripts/shared.ps1'), "Write-Output 'shared-local-post-upgrade-edit'`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $copyDiskA 'scripts/new-feature.ps1'), "Write-Output 'new-feature-local-post-upgrade-edit'`n", $utf8)
    $originBeforeRb = [IO.File]::ReadAllText((Join-Path $copyDiskA '.df-template-origin.json'), $utf8)
    $rbDryConflict = Invoke-DfCli -Arguments @('template', 'rollback', '-ProjectRoot', $copyDiskA, '-BackupId', $upg2.backupId, '-DryRun', '-Json')
    $rbDryObj = $rbDryConflict.StdOut | ConvertFrom-Json
    Assert-That (
        $rbDryConflict.ExitCode -eq 0 -and
        $rbDryObj.status -ceq 'conflict' -and
        $rbDryObj.hasConflicts -and
        @($rbDryObj.conflicts | Where-Object { $_.path -ceq 'scripts/shared.ps1' }).Count -eq 1 -and
        @($rbDryObj.conflicts | Where-Object { $_.path -ceq 'scripts/new-feature.ps1' }).Count -eq 1
    ) 'B01: rollback -DryRun reports conflicts for both upgraded and newly-added files edited locally'
    Assert-ThrowsCode { Restore-DfTemplateRollback -ProjectRoot $copyDiskA -BackupId $upg2.backupId } 'TEMPLATE_ROLLBACK_CONFLICTS' 'B01: rollback aborts fail-closed on post-upgrade local edits'
    Assert-That (
        ([IO.File]::ReadAllText((Join-Path $copyDiskA 'scripts/shared.ps1'), $utf8).Contains('shared-local-post-upgrade-edit')) -and
        ([IO.File]::ReadAllText((Join-Path $copyDiskA 'scripts/new-feature.ps1'), $utf8).Contains('new-feature-local-post-upgrade-edit')) -and
        ([IO.File]::ReadAllText((Join-Path $copyDiskA '.df-template-origin.json'), $utf8) -ceq $originBeforeRb)
    ) 'B01: conflict abort preserves post-upgrade edits in shared and added files byte-for-byte plus origin stamp'
    # Explicit -Force rollback succeeds cleanly after B01 verification, returning to base state before existing conflict check
    $rbForced = Invoke-DfCli -Arguments @('template', 'rollback', '-ProjectRoot', $copyDiskA, '-BackupId', $upg2.backupId, '-Force', '-Json')
    Assert-That ($rbForced.ExitCode -eq 0 -and (($rbForced.StdOut | ConvertFrom-Json).status -ceq 'rolled_back')) 'B01: rollback -Force applies when explicitly requested'

    # Conflict fails closed without modifying any file
    [IO.File]::WriteAllText((Join-Path $copyDiskA 'scripts/shared.ps1'), "Write-Output 'shared-local-conflict'`n", $utf8)
    $conflictCheck = Get-DfTemplateUpdates -ProjectRoot $copyDiskA
    Assert-That ($conflictCheck.status -ceq 'conflicts_detected' -and $conflictCheck.hasConflicts -and (@($conflictCheck.conflicts) -ccontains 'scripts/shared.ps1')) 'Get-DfTemplateUpdates flags diverged file as conflict'
    Assert-ThrowsCode { Invoke-DfTemplateUpgrade -ProjectRoot $copyDiskA } 'TEMPLATE_UPGRADE_CONFLICTS' 'Invoke-DfTemplateUpgrade aborts fail-closed on conflicts without overwriting files'
    Assert-That ([IO.File]::ReadAllText((Join-Path $copyDiskA 'scripts/shared.ps1'), $utf8).Contains('shared-local-conflict')) 'Conflict abort leaves local edited file untouched'

    # 11. df new auto-stamps .df-template-origin.json and df doctor exposes templateFeedback
    $newRes = Invoke-DfCli -Arguments @('new', '-Name', 'feedback-demo', '-Destination', $scaffoldDest, '-Profiles', 'ts-web', '-Tier', 'C1', '-RiskProfile', 'Lite', '-Json')
    $newObj = $newRes.StdOut | ConvertFrom-Json
    $scafOrigin = Join-Path $newObj.targetDir '.df-template-origin.json'
    $docCopy = Get-DfTemplateDoctorSummary -ProjectRoot $copyDiskA
    $docCanon = (Invoke-DfCli -Arguments @('doctor', '-ProjectRoot', $repoRoot, '-Json')).StdOut | ConvertFrom-Json
    Assert-That (
        $newRes.ExitCode -eq 0 -and
        (Test-Path -LiteralPath $scafOrigin -PathType Leaf) -and
        (([IO.File]::ReadAllText($scafOrigin, $utf8) | ConvertFrom-Json).copyMode -ceq 'scaffold') -and
        $docCanon.checks.templateFeedback.mode -ceq 'canonical' -and
        $docCanon.checks.templateFeedback.pass -and
        $docCopy.mode -ceq 'copy' -and
        $docCopy.outboxPushed -eq 1
    ) 'df new auto-stamps scaffold .df-template-origin.json and df doctor reports templateFeedback telemetry'

    $tplFeedbackCfg = [IO.File]::ReadAllText((Join-Path $repoRoot 'config/template-feedback.json'), $utf8) | ConvertFrom-Json
    Assert-That (
        (@($tplFeedbackCfg.managedPrefixes) -ccontains 'orchestrator/') -and
        (@($tplFeedbackCfg.managedPrefixes) -ccontains 'desktop/')
    ) 'config/template-feedback.json managedPrefixes includes orchestrator/ and desktop/'

    # 12. P0-01: Malicious proposal ID traversal in bundle JSON, Approve, and Deny fail closed without writing outside inbox
    $travZip = Join-Path $scratchRoot 'evil-id-traversal.zip'
    $travProp = [ordered]@{
        schemaVersion       = 1
        id                  = '../../../escaped-p0'
        createdAtUtc        = [DateTime]::UtcNow.ToString('o')
        status              = 'exported'
        originAlias         = 'copy-a'
        baseTemplateVersion = '1.0.0-v3.21'
        baseTemplateSha     = ('a' * 40)
        category            = 'bugfix'
        severity            = 'p1'
        title               = 'Traversal ID probe'
        problem             = 'Untrusted bundle ID must not escape inbox directory'
        solution            = 'Enforce strict proposal ID format and directory containment'
        verificationSteps   = @('Run regression test')
        touchedFiles        = @('scripts/helper.ps1')
        patchMode           = 'metadata_only'
        sanitizedPatch      = $null
        contentSha256       = ''
    }
    $travCanon = [ordered]@{
        schemaVersion       = [int]$travProp['schemaVersion']
        baseTemplateVersion = [string]$travProp['baseTemplateVersion']
        baseTemplateSha     = [string]$travProp['baseTemplateSha']
        category            = [string]$travProp['category']
        severity            = [string]$travProp['severity']
        title               = [string]$travProp['title']
        problem             = [string]$travProp['problem']
        solution            = [string]$travProp['solution']
        verificationSteps   = @($travProp['verificationSteps'] | ForEach-Object { [string]$_ })
        touchedFiles        = @($travProp['touchedFiles'] | ForEach-Object { [string]$_ } | Sort-Object)
        sanitizedPatch      = $null
    }
    $travCanonJson = $travCanon | ConvertTo-Json -Depth 6 -Compress
    $travProp['contentSha256'] = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($utf8.GetBytes($travCanonJson))).ToLowerInvariant()
    $travBytes = $utf8.GetBytes((($travProp | ConvertTo-Json -Depth 6) -replace "`r`n", "`n") + "`n")
    $travSha = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($travBytes)).ToLowerInvariant()
    $travManifest = [ordered]@{
        schemaVersion = 1
        bundleKind    = 'df-template-feedback-v1'
        createdAtUtc  = [DateTime]::UtcNow.ToString('o')
        itemCount     = 1
        entries       = @(
            [ordered]@{
                id            = $travProp['id']
                path          = 'proposals/safe.json'
                sha256        = $travSha
                bytes         = $travBytes.LongLength
                contentSha256 = $travProp['contentSha256']
            }
        )
    }
    $travManBytes = $utf8.GetBytes((($travManifest | ConvertTo-Json -Depth 6) -replace "`r`n", "`n") + "`n")
    $tz = [IO.Compression.ZipFile]::Open($travZip, [IO.Compression.ZipArchiveMode]::Create)
    try {
        foreach ($item in @(@{ n = 'proposals/safe.json'; b = $travBytes }, @{ n = 'bundle-manifest.json'; b = $travManBytes })) {
            $e = $tz.CreateEntry($item.n)
            $s = $e.Open()
            try { $s.Write($item.b, 0, $item.b.Length) } finally { $s.Dispose() }
        }
    } finally {
        $tz.Dispose()
    }
    $travZipHash = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([IO.File]::ReadAllBytes($travZip))).ToLowerInvariant()
    [IO.File]::WriteAllText("$travZip.sha256.json", (@{ sha256 = $travZipHash } | ConvertTo-Json), $utf8)
    Assert-ThrowsCode { Import-DfTemplateFeedbackBundle -TemplateRoot $tplRoot -BundlePath $travZip } 'TEMPLATE_FEEDBACK_INVALID_ID' 'Import rejects proposal JSON id traversal fail-closed'
    Assert-That (
        (-not (Test-Path -LiteralPath (Join-Path $tplRoot 'escaped-p0.json'))) -and
        (-not (Test-Path -LiteralPath (Join-Path $scratchRoot 'escaped-p0.json')))
    ) 'Malicious proposal id does not write outside inbox directory'
    Assert-ThrowsCode { Approve-DfTemplateInboxItem -TemplateRoot $tplRoot -Id '../evil' } 'TEMPLATE_FEEDBACK_INVALID_ID' 'Approve rejects traversal id fail-closed'
    Assert-ThrowsCode { Deny-DfTemplateInboxItem -TemplateRoot $tplRoot -Id '../evil' -Reason 'bad' } 'TEMPLATE_FEEDBACK_INVALID_ID' 'Deny rejects traversal id fail-closed'

    # 13. Audit A3 R05: removeConflicts must never report up_to_date
    $r05Tpl = Join-Path $scratchRoot 'r05-tpl'
    $r05Proj = Join-Path $scratchRoot 'r05-proj'
    [void][IO.Directory]::CreateDirectory((Join-Path $r05Tpl 'scripts'))
    [void][IO.Directory]::CreateDirectory((Join-Path $r05Tpl 'config'))
    [IO.File]::Copy((Join-Path $repoRoot 'config/template-feedback.json'), (Join-Path $r05Tpl 'config/template-feedback.json'))
    [IO.File]::Copy((Join-Path $repoRoot 'AGENTS.md'), (Join-Path $r05Tpl 'AGENTS.md'))
    [IO.File]::WriteAllText((Join-Path $r05Tpl 'scripts/df.ps1'), "`$cliVersion = '1.0.0-v1'`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $r05Tpl 'scripts/rem.ps1'), "Write-Output 'base'`n", $utf8)
    $null = Copy-DfTemplateClone -SourceRoot $r05Tpl -Destination $r05Proj -LinkTemplate
    [IO.File]::WriteAllText((Join-Path $r05Proj 'scripts/rem.ps1'), "Write-Output 'local-edit'`n", $utf8)
    [IO.File]::Delete((Join-Path $r05Tpl 'scripts/rem.ps1'))
    $r05Chk = (Invoke-DfCli -Arguments @('template', 'check-updates', '-ProjectRoot', $r05Proj, '-Json')).StdOut | ConvertFrom-Json
    Assert-That (
        $r05Chk.status -ceq 'manual_resolution_required' -and
        $r05Chk.manualResolutionRequired -eq $true -and
        $r05Chk.hasRemoveConflicts -eq $true -and
        (@($r05Chk.removeConflicts) -ccontains 'scripts/rem.ps1')
    ) 'R05: check-updates surfaces manual_resolution_required on removeConflicts'
    $r05UpgNoPrune = Invoke-DfTemplateUpgrade -ProjectRoot $r05Proj
    Assert-That (
        $r05UpgNoPrune.status -ceq 'manual_resolution_required' -and
        $r05UpgNoPrune.manualResolutionRequired -eq $true -and
        (@($r05UpgNoPrune.removeConflicts) -ccontains 'scripts/rem.ps1')
    ) 'R05: upgrade without -PruneRemoved returns manual_resolution_required instead of up_to_date'
    Assert-ThrowsCode { Invoke-DfTemplateUpgrade -ProjectRoot $r05Proj -PruneRemoved -DryRun } 'TEMPLATE_UPGRADE_CONFLICTS' 'R05: upgrade -PruneRemoved -DryRun stays fail-closed'

    # 14. Audit A3 R04: atomic compensation on locked upgrade/rollback + lineage check
    $r04Tpl = Join-Path $scratchRoot 'r04-tpl'
    $r04Proj = Join-Path $scratchRoot 'r04-proj'
    [void][IO.Directory]::CreateDirectory((Join-Path $r04Tpl 'scripts'))
    [void][IO.Directory]::CreateDirectory((Join-Path $r04Tpl 'config'))
    [IO.File]::Copy((Join-Path $repoRoot 'config/template-feedback.json'), (Join-Path $r04Tpl 'config/template-feedback.json'))
    [IO.File]::Copy((Join-Path $repoRoot 'AGENTS.md'), (Join-Path $r04Tpl 'AGENTS.md'))
    [IO.File]::WriteAllText((Join-Path $r04Tpl 'scripts/df.ps1'), "`$cliVersion = '1.0.0-v1'`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $r04Tpl 'scripts/a.ps1'), "1`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $r04Tpl 'scripts/z.ps1'), "1`n", $utf8)
    $null = Copy-DfTemplateClone -SourceRoot $r04Tpl -Destination $r04Proj -LinkTemplate
    [void][IO.Directory]::CreateDirectory((Join-Path $r04Proj 'src'))
    [IO.File]::WriteAllText((Join-Path $r04Proj 'src/user-local.txt'), "keep-me`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $r04Tpl 'scripts/df.ps1'), "`$cliVersion = '1.0.0-v2'`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $r04Tpl 'scripts/a.ps1'), "2`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $r04Tpl 'scripts/z.ps1'), "2`n", $utf8)

    # Case A: hold lock on scripts/z.ps1 during upgrade -> disk must compensate cleanly back to 1,1
    $lockZ = [IO.File]::Open((Join-Path $r04Proj 'scripts/z.ps1'), [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
    $upgFailed = $false
    try {
        try { $null = Invoke-DfTemplateUpgrade -ProjectRoot $r04Proj } catch { $upgFailed = $true }
    } finally {
        $lockZ.Dispose()
    }
    Assert-That (
        $upgFailed -and
        ([IO.File]::ReadAllText((Join-Path $r04Proj 'scripts/a.ps1'), $utf8).Trim() -ceq '1') -and
        ([IO.File]::ReadAllText((Join-Path $r04Proj 'scripts/z.ps1'), $utf8).Trim() -ceq '1') -and
        ([IO.File]::ReadAllText((Join-Path $r04Proj 'src/user-local.txt'), $utf8).Trim() -ceq 'keep-me')
    ) 'R04-A: failed upgrade on locked z.ps1 compensates a.ps1 back to 1 without touching user file'

    $r04Upg1 = Invoke-DfTemplateUpgrade -ProjectRoot $r04Proj
    Assert-That (
        $r04Upg1.status -ceq 'upgraded' -and
        ([IO.File]::ReadAllText((Join-Path $r04Proj 'scripts/a.ps1'), $utf8).Trim() -ceq '2') -and
        ([IO.File]::ReadAllText((Join-Path $r04Proj 'scripts/z.ps1'), $utf8).Trim() -ceq '2')
    ) 'R04-A: retry upgrade after lock release reaches clean 2,2 state'

    # Case B: hold lock on scripts/z.ps1 during rollback -> disk must compensate cleanly back to 2,2
    $lockZ2 = [IO.File]::Open((Join-Path $r04Proj 'scripts/z.ps1'), [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
    $rbFailed = $false
    try {
        try { $null = Restore-DfTemplateRollback -ProjectRoot $r04Proj -BackupId $r04Upg1.backupId } catch { $rbFailed = $true }
    } finally {
        $lockZ2.Dispose()
    }
    Assert-That (
        $rbFailed -and
        ([IO.File]::ReadAllText((Join-Path $r04Proj 'scripts/a.ps1'), $utf8).Trim() -ceq '2') -and
        ([IO.File]::ReadAllText((Join-Path $r04Proj 'scripts/z.ps1'), $utf8).Trim() -ceq '2')
    ) 'R04-B: failed rollback on locked z.ps1 compensates a.ps1 back to 2'

    # Case C: upgrade v2 -> v3 adding b.ps1; reject direct rollback to UPG-1 even with -Force; LIFO succeeds
    [IO.File]::WriteAllText((Join-Path $r04Tpl 'scripts/df.ps1'), "`$cliVersion = '1.0.0-v3'`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $r04Tpl 'scripts/b.ps1'), "3`n", $utf8)
    $r04Upg2 = Invoke-DfTemplateUpgrade -ProjectRoot $r04Proj
    Assert-ThrowsCode { Restore-DfTemplateRollback -ProjectRoot $r04Proj -BackupId $r04Upg1.backupId } 'TEMPLATE_ROLLBACK_LINEAGE_MISMATCH' 'R04-C: direct rollback to older backup rejected'
    Assert-ThrowsCode { Restore-DfTemplateRollback -ProjectRoot $r04Proj -BackupId $r04Upg1.backupId -Force } 'TEMPLATE_ROLLBACK_LINEAGE_MISMATCH' 'R04-C: lineage check enforced even with -Force'
    $r04Rb2 = Restore-DfTemplateRollback -ProjectRoot $r04Proj -BackupId $r04Upg2.backupId
    $r04Rb1 = Restore-DfTemplateRollback -ProjectRoot $r04Proj -BackupId $r04Upg1.backupId
    Assert-That (
        $r04Rb2.status -ceq 'rolled_back' -and
        $r04Rb1.status -ceq 'rolled_back' -and
        (-not (Test-Path -LiteralPath (Join-Path $r04Proj 'scripts/b.ps1'))) -and
        ([IO.File]::ReadAllText((Join-Path $r04Proj 'scripts/a.ps1'), $utf8).Trim() -ceq '1') -and
        ([IO.File]::ReadAllText((Join-Path $r04Proj 'scripts/z.ps1'), $utf8).Trim() -ceq '1') -and
        ([IO.File]::ReadAllText((Join-Path $r04Proj 'src/user-local.txt'), $utf8).Trim() -ceq 'keep-me')
    ) 'R04-C: LIFO rollback restores clean v1 state and removes b.ps1'

    Write-Output "DF-TEMPLATE-FEEDBACK-REGRESSIONS: $passed passed, 0 failed"
} finally {
    if (Test-Path -LiteralPath $scratchRoot) {
        Remove-Item -LiteralPath $scratchRoot -Recurse -Force -ErrorAction SilentlyContinue
    }
}

$t486Checks = Join-Path $PSScriptRoot 'df-t486-backup-template-checks.ps1'
& (Join-Path $PSHOME 'pwsh.exe') -NoLogo -NoProfile -File $t486Checks
if ($LASTEXITCODE -ne 0) {
    throw "T486_CHECKS_FAILED:exit=$LASTEXITCODE"
}
