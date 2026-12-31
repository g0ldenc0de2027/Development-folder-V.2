#Requires -Version 7.6
[CmdletBinding()]
param(
    [string]$RepoRoot = (Split-Path -Parent $PSScriptRoot)
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$script:passed = 0
$script:failed = 0

function Assert-T598 {
    param([bool]$Condition, [string]$Message)
    if ($Condition) {
        $script:passed++
        Write-Output "PASS: $Message"
    } else {
        $script:failed++
        Write-Output "FAIL: $Message"
    }
}

$utf8NoBom = [Text.UTF8Encoding]::new($false)
$dfScript = Join-Path $RepoRoot 'scripts/df.ps1'
$installerScript = Join-Path $RepoRoot 'scripts/install-control-center.ps1'
$mcpScript = Join-Path $RepoRoot 'scripts/df-mcp.ps1'

# 1. Static safety checks on installer & DfMcpToolCall
$instText = [IO.File]::ReadAllText($installerScript, $utf8NoBom)
Assert-T598 ($instText.Contains('[IO.Directory]::Move($SourcePath, $DestPath)')) 'installer uses [IO.Directory]::Move instead of Move-Item -Force'
Assert-T598 ($instText.Contains('DfControlCenterInstallerMutex')) 'installer acquires cross-process named Mutex'
Assert-T598 ($instText.Contains('PLUGIN_POSTSWAP_STAGING_NESTED')) 'installer runs post-swap nested staging check'
Assert-T598 ($instText.Contains('PLUGIN_POSTSWAP_INTEGRITY_FAILED')) 'installer runs post-swap full SHA-256 verification'
Assert-T598 ($instText.Contains('DF_CONTROL_DATA_DIR = $testDataDir')) 'installer isolates DF_CONTROL_DATA_DIR during npm test'
Assert-T598 ($instText.Contains('foreach ($srcRel in $srcFiles.Keys)')) 'installer pre-install drift check detects missing files'

$toolCallText = [IO.File]::ReadAllText((Join-Path $RepoRoot 'scripts/lib/DfMcpToolCall.ps1'), $utf8NoBom)
Assert-T598 ($toolCallText -match "orch_\*.*design_\*[\s\S]{0,120}-or\s+\[string\]::IsNullOrWhiteSpace\(\`$callerRole\)") 'DfMcpToolCall requires BOTH callerProject and callerRole for orch_* and design_*'

$tempRoot = Join-Path ([IO.Path]::GetTempPath()) ('df-t598-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
[void][IO.Directory]::CreateDirectory($tempRoot)
try {
    # 2. df doctor detects nested staging/, missing files, and hash mismatch as corrupted (pass=false)
    $prevPluginDir = $env:DF_DOCTOR_PLUGIN_DIR
    $prevAcDir = $env:DF_DOCTOR_AC_DIR
    try {
        $env:DF_DOCTOR_AC_DIR = Join-Path $tempRoot 'no-ac'
        $corruptDir = Join-Path $tempRoot 'corrupt-plugin'
        [void][IO.Directory]::CreateDirectory((Join-Path $corruptDir 'staging'))
        $headSha = (& git -C $RepoRoot rev-parse HEAD).Trim()
        $fileA = Join-Path $corruptDir 'a.txt'
        [IO.File]::WriteAllText($fileA, "hello`n", $utf8NoBom)
        $badHash = '0' * 64
        $manifestObj = @{
            schemaVersion = 1
            sourceCommit  = $headSha
            sourceState   = 'clean'
            files         = @{ 'a.txt' = $badHash; 'missing.txt' = ('1' * 64) }
        }
        [IO.File]::WriteAllText((Join-Path $corruptDir 'install-manifest.json'), ($manifestObj | ConvertTo-Json -Depth 4), $utf8NoBom)
        $env:DF_DOCTOR_PLUGIN_DIR = $corruptDir
        $rawCorrupt = (& pwsh -NoLogo -NoProfile -File $dfScript doctor -ProjectRoot $RepoRoot -Json 2>$null) -join "`n"
        $rcCorrupt = $LASTEXITCODE
        $docCorrupt = $rawCorrupt | ConvertFrom-Json
        Assert-T598 ($rcCorrupt -ne 0) 'df doctor exits non-zero on corrupted plugin in standard mode'
        Assert-T598 ($docCorrupt.checks.pluginSync.status -ceq 'corrupted' -and $docCorrupt.checks.pluginSync.pass -eq $false) 'df doctor reports pluginSync corrupted & pass=false'
        Assert-T598 ($docCorrupt.checks.pluginSync.stagingNested -eq $true -and $docCorrupt.checks.pluginSync.missingFilesCount -eq 1 -and $docCorrupt.checks.pluginSync.mismatchedFilesCount -eq 1) 'df doctor counts nested staging, missing, and mismatched files accurately'

        # 2b. Clean valid plugin passes
        $goodDir = Join-Path $tempRoot 'good-plugin'
        [void][IO.Directory]::CreateDirectory((Join-Path $goodDir 'scripts'))
        $goodFile = Join-Path $goodDir 'scripts/ok.mjs'
        [IO.File]::WriteAllText($goodFile, "export const ok = true;`n", $utf8NoBom)
        $goodHash = (Get-FileHash -LiteralPath $goodFile -Algorithm SHA256).Hash.ToLowerInvariant()
        [IO.File]::WriteAllText((Join-Path $goodDir 'hooks.json'), '{"h":{"PostToolUse":[{"hooks":[{"command":"node ./scripts/ok.mjs"}]}]}}', $utf8NoBom)
        $goodManifest = @{
            schemaVersion = 1
            sourceCommit  = $headSha
            sourceState   = 'clean'
            files         = @{ 'scripts/ok.mjs' = $goodHash }
        }
        [IO.File]::WriteAllText((Join-Path $goodDir 'install-manifest.json'), ($goodManifest | ConvertTo-Json -Depth 4), $utf8NoBom)
        $env:DF_DOCTOR_PLUGIN_DIR = $goodDir
        $rawGood = (& pwsh -NoLogo -NoProfile -File $dfScript doctor -ProjectRoot $RepoRoot -Json 2>$null) -join "`n"
        $docGood = $rawGood | ConvertFrom-Json
        Assert-T598 ($docGood.checks.pluginSync.status -ceq 'synced' -and $docGood.checks.pluginSync.pass -eq $true -and $docGood.checks.pluginSync.filesChecked -eq 1 -and $docGood.checks.pluginSync.hooksOk -eq $true) 'df doctor reports synced when all manifest hashes and hooks exist'

        # 2c. Missing hook script marks corrupted
        Remove-Item -LiteralPath $goodFile -Force
        $goodManifest.files = @{}
        [IO.File]::WriteAllText((Join-Path $goodDir 'install-manifest.json'), ($goodManifest | ConvertTo-Json -Depth 4), $utf8NoBom)
        $rawHook = (& pwsh -NoLogo -NoProfile -File $dfScript doctor -ProjectRoot $RepoRoot -Json 2>$null) -join "`n"
        $docHook = $rawHook | ConvertFrom-Json
        Assert-T598 ($docHook.checks.pluginSync.status -ceq 'corrupted' -and $docHook.checks.pluginSync.hooksOk -eq $false -and $docHook.checks.pluginSync.pass -eq $false) 'df doctor marks missing hooks.json script as corrupted'

        # 2c2. Malformed SHA-256 hash in manifest marks corrupted
        $badHashDir = Join-Path $tempRoot 'badhash-plugin'
        [void][IO.Directory]::CreateDirectory($badHashDir)
        [IO.File]::WriteAllText((Join-Path $badHashDir 'ok.txt'), "ok`n", $utf8NoBom)
        [IO.File]::WriteAllText((Join-Path $badHashDir 'install-manifest.json'), (@{ schemaVersion = 1; sourceCommit = $headSha; sourceState = 'clean'; files = @{ 'ok.txt' = 'not-a-sha256' } } | ConvertTo-Json -Depth 4), $utf8NoBom)
        $env:DF_DOCTOR_PLUGIN_DIR = $badHashDir
        $rawBadH = (& pwsh -NoLogo -NoProfile -File $dfScript doctor -ProjectRoot $RepoRoot -Json 2>$null) -join "`n"
        $docBadH = $rawBadH | ConvertFrom-Json
        Assert-T598 ($docBadH.checks.pluginSync.status -ceq 'corrupted' -and $docBadH.checks.pluginSync.mismatchedFilesCount -eq 1 -and $docBadH.checks.pluginSync.pass -eq $false) 'df doctor rejects malformed SHA-256 hash in install-manifest.json'

        # 2d. autoCalibrate pending > 0 warns in standard mode and fails in -Release mode
        $pendingAc = Join-Path $tempRoot 'pending-ac'
        [void][IO.Directory]::CreateDirectory($pendingAc)
        [IO.File]::WriteAllText((Join-Path $pendingAc 'pending.jsonl'), '{"err":"x"}' + "`n", $utf8NoBom)
        $env:DF_DOCTOR_AC_DIR = $pendingAc
        $env:DF_DOCTOR_PLUGIN_DIR = Join-Path $tempRoot 'no-plugin'
        $rawAc = (& pwsh -NoLogo -NoProfile -File $dfScript doctor -ProjectRoot $RepoRoot -Json 2>$null) -join "`n"
        $docAc = $rawAc | ConvertFrom-Json
        Assert-T598 ($docAc.checks.autoCalibrate.status -ceq 'pending' -and $docAc.checks.autoCalibrate.pass -eq $true -and $docAc.checks.autoCalibrate.pendingCount -eq 1) 'df doctor warns autoCalibrate pending in standard mode'
        $rawAcRel = (& pwsh -NoLogo -NoProfile -File $dfScript doctor -ProjectRoot $RepoRoot -Release -Json 2>$null) -join "`n"
        $docAcRel = $rawAcRel | ConvertFrom-Json
        Assert-T598 ($docAcRel.checks.autoCalibrate.status -ceq 'pending' -and $docAcRel.checks.autoCalibrate.pass -eq $false -and $docAcRel.checks.autoCalibrate.pendingCount -eq 1) 'df doctor -Release fails autoCalibrate when pendingCount > 0'
    } finally {
        $env:DF_DOCTOR_PLUGIN_DIR = $prevPluginDir
        $env:DF_DOCTOR_AC_DIR = $prevAcDir
    }

    # 3. df mcp manifest includes -CallerProjectId and -CallerRole
    $manRaw = (& pwsh -NoLogo -NoProfile -File $dfScript mcp manifest -ProjectRoot $RepoRoot -Json 2>$null) -join "`n"
    $manObj = $manRaw | ConvertFrom-Json
    $manArgs = @($manObj.mcpServers.'df-studio'.args)
    Assert-T598 (($manArgs -ccontains '-CallerProjectId') -and ($manArgs -ccontains '-CallerRole')) 'df mcp manifest emits -CallerProjectId and -CallerRole'

    # 4. df-mcp.ps1 auto-binds CallerProjectId when omitted so lifecycle_status does not return MCP_SESSION_UNBOUND
    $req = '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"lifecycle_status","arguments":{}}}'
    $mcpOut = ($req | & pwsh -NoLogo -NoProfile -NonInteractive -File $mcpScript -ProjectRoot $RepoRoot -IndexPath (Join-Path $tempRoot 'kb.sqlite') -AuditLogPath (Join-Path $tempRoot 'audit.jsonl') 2>$null) -join "`n"
    $mcpResp = $mcpOut | ConvertFrom-Json
    $mcpText = [string]$mcpResp.result.content[0].text
    Assert-T598 (-not $mcpText.Contains('MCP_SESSION_UNBOUND')) 'df-mcp.ps1 auto-binds CallerProjectId from project passport for lifecycle_status'
} finally {
    if (Test-Path -LiteralPath $tempRoot) {
        Remove-Item -LiteralPath $tempRoot -Recurse -Force -ErrorAction SilentlyContinue
    }
}

$verdict = if ($script:failed -eq 0) { 'PASS' } else { 'FAIL' }
Write-Output "T598-REGRESSIONS=$verdict ($script:passed passed, $script:failed failed)"
if ($script:failed -gt 0) { exit 1 }
