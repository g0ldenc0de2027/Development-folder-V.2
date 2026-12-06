#Requires -Version 7.6
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

$repoRoot = Split-Path -Parent $PSScriptRoot
$dfPath = Join-Path $repoRoot 'scripts/df.ps1'
$utf8 = [Text.UTF8Encoding]::new($false, $true)
$passed = 0

function Assert-That([bool]$Condition, [string]$Name) {
    if (-not $Condition) { throw "ASSERT_FAILED:$Name" }
    $script:passed++
    Write-Output "PASS: $Name"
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

    # 1. Seed a lightweight canonical template folder + bare clone of it
    [void][IO.Directory]::CreateDirectory((Join-Path $tplRoot 'scripts'))
    [void][IO.Directory]::CreateDirectory((Join-Path $tplRoot 'config'))
    [IO.File]::Copy((Join-Path $repoRoot 'config/template-feedback.json'), (Join-Path $tplRoot 'config/template-feedback.json'))
    [IO.File]::Copy((Join-Path $repoRoot 'AGENTS.md'), (Join-Path $tplRoot 'AGENTS.md'))
    [IO.File]::WriteAllText((Join-Path $tplRoot 'scripts/helper.ps1'), "Write-Output 'v1'`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $tplRoot 'scripts/df.ps1'), "`$cliVersion = '1.0.0-v3.20'`n", $utf8)

    # 2. df template clone -InitGit -LinkTemplate creates clean isolated copy with origin stamp + journal
    $cloneRes = Invoke-DfCli -Arguments @('template', 'clone', '-ProjectRoot', $tplRoot, '-Destination', $copyDiskA, '-InitGit', '-LinkTemplate', '-Json')
    Assert-That ($cloneRes.ExitCode -eq 0) 'df template clone -InitGit -LinkTemplate exits 0'
    $cloneObj = $cloneRes.StdOut | ConvertFrom-Json
    $originFile = Join-Path $copyDiskA '.df-template-origin.json'
    $journalFile = Join-Path $copyDiskA 'TEMPLATE-IMPROVEMENTS.md'
    $etalonFile = Join-Path $copyDiskA '.etalon.json'
    Assert-That (
        $cloneObj.status -ceq 'cloned' -and
        $cloneObj.templateVersion -ceq '1.0.0-v3.20' -and
        (Test-Path -LiteralPath $originFile -PathType Leaf) -and
        (Test-Path -LiteralPath $journalFile -PathType Leaf) -and
        (Test-Path -LiteralPath $etalonFile -PathType Leaf)
    ) 'clone stamps .df-template-origin.json, TEMPLATE-IMPROVEMENTS.md, and .etalon.json'

    # 3. df template stamp -FromCurrent works on existing un-stamped folder
    [void][IO.Directory]::CreateDirectory((Join-Path $existingDir 'scripts'))
    [IO.File]::WriteAllText((Join-Path $existingDir 'scripts/tool.ps1'), "# tool`n", $utf8)
    $stampRes = Invoke-DfCli -Arguments @('template', 'stamp', '-ProjectRoot', $existingDir, '-FromCurrent', '-Json')
    Assert-That ($stampRes.ExitCode -eq 0 -and ($stampRes.StdOut | ConvertFrom-Json).status -ceq 'stamped' -and (Test-Path -LiteralPath (Join-Path $existingDir '.df-template-origin.json'))) 'df template stamp -FromCurrent initializes .df-template-origin.json on existing folder'

    # 4. Product code edits stay ignored while managed template edits trigger df template diff
    [void][IO.Directory]::CreateDirectory((Join-Path $copyDiskA 'src'))
    [IO.File]::WriteAllText((Join-Path $copyDiskA 'src/app.ts'), "export const ok = true;`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $copyDiskA 'scripts/helper.ps1'), "Write-Output 'v2-improved'`n", $utf8)

    $diffRes = Invoke-DfCli -Arguments @('template', 'diff', '-ProjectRoot', $copyDiskA, '-Json')
    $diffObj = $diffRes.StdOut | ConvertFrom-Json
    Assert-That (
        $diffRes.ExitCode -eq 0 -and
        $diffObj.status -ceq 'drift_detected' -and
        $diffObj.driftCount -eq 1 -and
        (@($diffObj.modifiedFiles) -ccontains 'scripts/helper.ps1') -and
        (@($diffObj.addedManagedFiles) -cnotcontains 'src/app.ts')
    ) 'df template diff detects managed template drift and ignores product src/ files'

    # 5. Fail-closed sanitizer blocks secret, host path, personal email, and product code paths
    $badSecret = Invoke-DfCli -Arguments @('template', 'capture', '-ProjectRoot', $copyDiskA, '-Title', 'bad', '-Category', 'bugfix', '-Problem', 'ghp_1234567890abcdefghij123456', '-Solution', 'fix', '-Files', 'scripts/helper.ps1', '-Json')
    $badPath = Invoke-DfCli -Arguments @('template', 'capture', '-ProjectRoot', $copyDiskA, '-Title', 'bad', '-Category', 'bugfix', '-Problem', 'C:\Users\alice\repo leaked', '-Solution', 'fix', '-Files', 'scripts/helper.ps1', '-Json')
    $badEmail = Invoke-DfCli -Arguments @('template', 'capture', '-ProjectRoot', $copyDiskA, '-Title', 'bad', '-Category', 'bugfix', '-Problem', 'contact dev@company-private.org', '-Solution', 'fix', '-Files', 'scripts/helper.ps1', '-Json')
    $badScope = Invoke-DfCli -Arguments @('template', 'capture', '-ProjectRoot', $copyDiskA, '-Title', 'bad', '-Category', 'bugfix', '-Problem', 'app logic', '-Solution', 'app fix', '-Files', 'src/app.ts', '-Json')
    $badUnc = Invoke-DfCli -Arguments @('template', 'push', '-ProjectRoot', $copyDiskA, '-TemplateRoot', '\\fileserver\share\template', '-Json')
    Assert-That (
        $badSecret.ExitCode -ne 0 -and $badSecret.StdErr.Contains('TEMPLATE_FEEDBACK_SECRET_DETECTED') -and
        $badPath.ExitCode -ne 0 -and $badPath.StdErr.Contains('TEMPLATE_FEEDBACK_HOST_PATH_LEAK') -and
        $badEmail.ExitCode -ne 0 -and $badEmail.StdErr.Contains('TEMPLATE_FEEDBACK_EMAIL_LEAK') -and
        $badScope.ExitCode -ne 0 -and $badScope.StdErr.Contains('TEMPLATE_FEEDBACK_OUT_OF_SCOPE_PATH') -and
        $badUnc.ExitCode -ne 0 -and $badUnc.StdErr.Contains('TEMPLATE_PATH_UNC_OR_DEVICE')
    ) 'Fail-closed sanitizer rejects secrets, host paths, personal emails, product scope paths, and UNC roots'

    # 6. Offline capture -IncludePatch writes TEMPLATE-IMPROVEMENTS.md + outbox JSON with clean LF diff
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
    $push1 = Invoke-DfCli -Arguments @('template', 'push', '-ProjectRoot', $copyDiskA, '-Json')
    $push1Obj = $push1.StdOut | ConvertFrom-Json
    $push2 = Invoke-DfCli -Arguments @('template', 'push', '-ProjectRoot', $copyDiskA, '-Id', $capObj.id, '-Json')
    $push2Obj = $push2.StdOut | ConvertFrom-Json
    Assert-That (
        $push1.ExitCode -eq 0 -and
        $push1Obj.pushedCount -eq 1 -and
        ($push1Obj.pushedIds -ccontains $capObj.id) -and
        $push2.ExitCode -eq 0 -and
        $push2Obj.pushedCount -eq 0 -and
        ($push2Obj.skippedDuplicates -ccontains $capObj.id)
    ) 'df template push delivers directly via .etalon.json and deduplicates repeat pushes'

    # 8. Cross-machine Export -> Inbox Import + Security guards (tampered sidecar & zip-slip)
    $null = Invoke-DfCli -Arguments @('template', 'clone', '-ProjectRoot', $tplRoot, '-Destination', $copyOfflineB, '-InitGit', '-Json')
    [IO.File]::WriteAllText((Join-Path $copyOfflineB 'scripts/helper.ps1'), "Write-Output 'v3-offline'`n", $utf8)
    $capB = (Invoke-DfCli -Arguments @('template', 'capture', '-ProjectRoot', $copyOfflineB, '-Title', 'Offline helper boost', '-Category', 'performance', '-Problem', 'Offline scenario needs faster v3 helper', '-Solution', 'Emit v3-offline cleanly', '-IncludePatch', '-Json')).StdOut | ConvertFrom-Json
    $expRes = Invoke-DfCli -Arguments @('template', 'export', '-ProjectRoot', $copyOfflineB, '-OutPath', $bundleZip, '-Json')
    $expObj = $expRes.StdOut | ConvertFrom-Json
    Assert-That (
        $expRes.ExitCode -eq 0 -and
        $expObj.status -ceq 'exported' -and
        $expObj.itemCount -eq 1 -and
        (Test-Path -LiteralPath $bundleZip -PathType Leaf) -and
        (Test-Path -LiteralPath "$bundleZip.sha256.json" -PathType Leaf)
    ) 'df template export packages offline bundle + sha256 sidecar'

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
    $impEvil = Invoke-DfCli -Arguments @('template', 'inbox', 'import', '-ProjectRoot', $tplRoot, '-BundlePath', $evilZip, '-Json')
    Assert-That ($impEvil.ExitCode -ne 0 -and $impEvil.StdErr.Contains('TEMPLATE_ZIP_SLIP')) 'df template inbox import rejects zip-slip paths fail-closed'

    $impOk = Invoke-DfCli -Arguments @('template', 'inbox', 'import', '-ProjectRoot', $tplRoot, '-BundlePath', $bundleZip, '-Json')
    $impObj = $impOk.StdOut | ConvertFrom-Json
    Assert-That ($impOk.ExitCode -eq 0 -and $impObj.importedCount -eq 1 -and ($impObj.importedIds -ccontains $capB.id)) 'df template inbox import accepts verified portable bundle cleanly'

    # 9. Inbox triage: list, validate, accept (writes task-brief.md), reject (requires reason)
    $listRes = (Invoke-DfCli -Arguments @('template', 'inbox', 'list', '-ProjectRoot', $tplRoot, '-Json')).StdOut | ConvertFrom-Json
    $valRes = (Invoke-DfCli -Arguments @('template', 'inbox', 'validate', '-ProjectRoot', $tplRoot, '-Id', $capObj.id, '-Json')).StdOut | ConvertFrom-Json
    $accRes = (Invoke-DfCli -Arguments @('template', 'inbox', 'accept', '-ProjectRoot', $tplRoot, '-Id', $capObj.id, '-TaskId', 'T-999', '-Json')).StdOut | ConvertFrom-Json
    $rejFail = Invoke-DfCli -Arguments @('template', 'inbox', 'reject', '-ProjectRoot', $tplRoot, '-Id', $capB.id, '-Reason', '   ', '-Json')
    $rejOk = (Invoke-DfCli -Arguments @('template', 'inbox', 'reject', '-ProjectRoot', $tplRoot, '-Id', $capB.id, '-Reason', 'Superseded by T-999', '-Json')).StdOut | ConvertFrom-Json
    Assert-That (
        $listRes.counts.pending -eq 2 -and
        $valRes.status -ceq 'valid' -and
        $accRes.status -ceq 'accepted' -and
        (Test-Path -LiteralPath $accRes.taskBriefPath -PathType Leaf) -and
        ([IO.File]::ReadAllText($accRes.taskBriefPath, $utf8).Contains('T-999')) -and
        $rejFail.ExitCode -ne 0 -and $rejFail.StdErr.Contains('TEMPLATE_INBOX_REJECT_REASON_REQUIRED') -and
        $rejOk.status -ceq 'rejected'
    ) 'df template inbox list/validate/accept/reject triage works fail-closed'

    # 10. df new auto-stamps .df-template-origin.json and df doctor exposes templateFeedback
    $newRes = Invoke-DfCli -Arguments @('new', '-Name', 'feedback-demo', '-Destination', $scaffoldDest, '-Profiles', 'ts-web', '-Tier', 'C1', '-RiskProfile', 'Lite', '-Json')
    $newObj = $newRes.StdOut | ConvertFrom-Json
    $scafOrigin = Join-Path $newObj.targetDir '.df-template-origin.json'
    $docCopy = (Invoke-DfCli -Arguments @('doctor', '-ProjectRoot', $copyDiskA, '-Json') ).StdOut | ConvertFrom-Json
    $docCanon = (Invoke-DfCli -Arguments @('doctor', '-ProjectRoot', $repoRoot, '-Json')).StdOut | ConvertFrom-Json
    Assert-That (
        $newRes.ExitCode -eq 0 -and
        (Test-Path -LiteralPath $scafOrigin -PathType Leaf) -and
        (([IO.File]::ReadAllText($scafOrigin, $utf8) | ConvertFrom-Json).copyMode -ceq 'scaffold') -and
        $docCanon.checks.templateFeedback.mode -ceq 'canonical' -and
        $docCanon.checks.templateFeedback.pass -and
        $docCopy.checks.templateFeedback.mode -ceq 'copy' -and
        $docCopy.checks.templateFeedback.driftCount -eq 1 -and
        $docCopy.checks.templateFeedback.outboxPushed -eq 1
    ) 'df new auto-stamps scaffold .df-template-origin.json and df doctor reports templateFeedback telemetry'

    Write-Output "DF-TEMPLATE-FEEDBACK-REGRESSIONS: $passed passed, 0 failed"
} finally {
    if (Test-Path -LiteralPath $scratchRoot) {
        Remove-Item -LiteralPath $scratchRoot -Recurse -Force -ErrorAction SilentlyContinue
    }
}
