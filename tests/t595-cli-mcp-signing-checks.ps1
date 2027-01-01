#Requires -Version 7.6
[CmdletBinding()]
param([string]$TempRoot = [IO.Path]::GetTempPath())

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$repoRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$utf8 = [Text.UTF8Encoding]::new($false)
$passed = 0

function Assert-T595 {
    param([bool]$Condition, [string]$Message)
    if (-not $Condition) {
        throw "T595_FAIL: $Message"
    }
    $script:passed++
    Write-Output "PASS: $Message"
}

$fixtureRoot = Join-Path $TempRoot ('df-t595-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
[void][IO.Directory]::CreateDirectory($fixtureRoot)

try {
    # 1. MCP readOnlyHint Annotations Gate (PowerShell df-studio: all 41 tools)
    Import-Module (Join-Path $repoRoot 'scripts/lib/DfMcp.psm1') -Force
    $defs = @(Get-McpToolDefinitions)
    Assert-T595 ($defs.Count -eq 41) "DfMcp exposes exactly 41 tools (got $($defs.Count))"
    $badMcp = @()
    foreach ($d in $defs) {
        $ann = $d['annotations']
        if ($null -eq $ann -or
            $ann['readOnlyHint'] -isnot [bool] -or
            $ann['destructiveHint'] -isnot [bool] -or
            $ann['idempotentHint'] -isnot [bool] -or
            $ann['openWorldHint'] -isnot [bool]) {
            $badMcp += [string]$d['name']
        }
    }
    Assert-T595 ($badMcp.Count -eq 0) "All 41 DfMcp tools carry boolean MCP annotations (bad=$($badMcp -join ','))"
    $captureDef = $defs | Where-Object { $_['name'] -ceq 'kb_capture_draft' } | Select-Object -First 1
    $briefDef = $defs | Where-Object { $_['name'] -ceq 'project_brief' } | Select-Object -First 1
    Assert-T595 ($captureDef['annotations']['readOnlyHint'] -eq $false -and $briefDef['annotations']['readOnlyHint'] -eq $true) 'kb_capture_draft is non-readOnly and project_brief is readOnly'

    # 2. MCP readOnlyHint Annotations Gate (control-center mcp-server.mjs)
    $ccMcpPath = Join-Path $repoRoot 'control-center/src/server/mcp-server.mjs'
    $ccMcpText = [IO.File]::ReadAllText($ccMcpPath, $utf8)
    Assert-T595 ($ccMcpText.Contains('annotations: buildAnnotations(t.name)') -and
        $ccMcpText.Contains('readOnlyHint: true') -and
        $ccMcpText.Contains('destructiveHint: isDestructive') -and
        $ccMcpText.Contains('getToolAuthPolicy')) 'control-center mcp-server.mjs emits MCP annotations for all model and module tools'

    # 3. StudioSigning: collision & overwrite guard + atomic write
    Import-Module (Join-Path $repoRoot 'scripts/lib/StudioSigning.psm1') -Force
    $keyDir = Join-Path $fixtureRoot 'keys'
    $kp = New-DfSigningKeyPair -OutDir $keyDir -KeyId 't595'
    $artPath = Join-Path $fixtureRoot 'release.zip'
    [IO.File]::WriteAllText($artPath, 'synthetic-artifact-body', $utf8)

    $collArt = $false
    try { $null = New-DfArtifactSignature -ArtifactPath $artPath -PrivateKeyPath $kp.privateKeyPath -OutPath $artPath } catch { $collArt = ($_.Exception.Message -ceq 'SIGNING_OUTPATH_COLLISION') }
    Assert-T595 $collArt 'StudioSigning rejects -OutPath colliding with -ArtifactPath'

    $collKey = $false
    try { $null = New-DfArtifactSignature -ArtifactPath $artPath -PrivateKeyPath $kp.privateKeyPath -OutPath $kp.privateKeyPath } catch { $collKey = ($_.Exception.Message -ceq 'SIGNING_OUTPATH_COLLISION') }
    Assert-T595 $collKey 'StudioSigning rejects -OutPath colliding with -PrivateKeyPath'

    $sigOut = Join-Path $fixtureRoot 'release.sig.json'
    $null = New-DfArtifactSignature -ArtifactPath $artPath -PrivateKeyPath $kp.privateKeyPath -OutPath $sigOut -Signer 't595'
    $noOverwrite = $false
    try { $null = New-DfArtifactSignature -ArtifactPath $artPath -PrivateKeyPath $kp.privateKeyPath -OutPath $sigOut -Signer 't595' } catch { $noOverwrite = ($_.Exception.Message -ceq 'SIGNING_OUTPATH_EXISTS') }
    Assert-T595 $noOverwrite 'StudioSigning refuses silent overwrite of existing -OutPath without -Force'
    $forced = New-DfArtifactSignature -ArtifactPath $artPath -PrivateKeyPath $kp.privateKeyPath -OutPath $sigOut -Signer 't595-force' -Force
    Assert-T595 ($forced.status -ceq 'signed' -and $forced.signer -ceq 't595-force') 'StudioSigning allows explicit -Force atomic overwrite'

    # 4. ProjectFactory: relative -Destination resolves against PowerShell $PWD
    Import-Module (Join-Path $repoRoot 'scripts/lib/ProjectFactory.psm1') -Force
    $relParent = Join-Path $fixtureRoot 'rel-base'
    [void][IO.Directory]::CreateDirectory($relParent)
    Push-Location -LiteralPath $relParent
    try {
        $dry = New-DfProject -ControlPlaneRoot $repoRoot -Name 't595-rel-proj' -Destination '.\sub-dest' -Profiles @('ts-web') -DryRun
        $expectedDest = [IO.Path]::GetFullPath((Join-Path $relParent 'sub-dest\t595-rel-proj'))
        Assert-T595 ([IO.Path]::GetFullPath([string]$dry.targetDir).Equals($expectedDest, [StringComparison]::OrdinalIgnoreCase)) "ProjectFactory resolves relative -Destination against PS PWD ($($dry.targetDir))"
    } finally {
        Pop-Location
    }

    # 5. KbIndexFederation: fail-closed sanitizer & preserve path security errors
    $kbFedText = [IO.File]::ReadAllText((Join-Path $repoRoot 'scripts/lib/KbIndexFederation.ps1'), $utf8)
    Assert-T595 ($kbFedText.Contains("throw 'KB_SANITIZER_UNAVAILABLE'") -and $kbFedText.Contains('$catalogBytesBackup') -and $kbFedText.Contains('KB_SYMLINK_')) 'KbIndexFederation has compensating rollback, KB_SANITIZER_UNAVAILABLE fail-closed, and preserved path errors'

    # 6. SpecEngine: -Strict requires verified evidence report & -BaseRef validated
    $specEngText = [IO.File]::ReadAllText((Join-Path $repoRoot 'scripts/lib/SpecEngine.psm1'), $utf8)
    Assert-T595 ($specEngText.Contains('EVIDENCE_REPORT_REQUIRED_STRICT') -and $specEngText.Contains('SPEC_BASE_REF_INVALID') -and $specEngText.Contains('changedSinceBaseRef')) 'SpecEngine enforces verified evidence report under -Strict and validates -BaseRef'

    # 7. DfCliCommands: LocalCi arg forwarding & LASTEXITCODE resets
    $dfCliText = [IO.File]::ReadAllText((Join-Path $repoRoot 'scripts/lib/DfCliCommands.ps1'), $utf8)
    Assert-T595 ($dfCliText.Contains("'LocalCiMode'") -and
        $dfCliText.Contains("'LocalCiReport'") -and
        $dfCliText.Contains("'LocalCiPin'") -and
        $dfCliText.Contains("'LocalCiFilter'") -and
        $dfCliText.Contains("if (`$lcStatus -cne 'ready') { `$dfHandlerExit = 1; return }")) 'DfCliCommands forwards full LocalCi args and returns non-zero on incomplete status'

    $pushSizeIdx = $dfCliText.IndexOf("} elseif (`$parsed.Switches['PushSize']) {")
    $secWatchIdx = $dfCliText.IndexOf("} elseif (`$parsed.Switches['SecurityWatch']) {")
    Assert-T595 ($pushSizeIdx -ge 0 -and $dfCliText.Substring($pushSizeIdx, 120).Contains('$global:LASTEXITCODE = 0') -and
        $secWatchIdx -ge 0 -and $dfCliText.Substring($secWatchIdx, 120).Contains('$global:LASTEXITCODE = 0')) 'DfCliCommands resets $global:LASTEXITCODE before -PushSize and -SecurityWatch'

    # 8. configure-local.ps1 resets $global:LASTEXITCODE before install-portable-hooks.ps1
    $cfgLocalText = [IO.File]::ReadAllText((Join-Path $repoRoot 'scripts/github/configure-local.ps1'), $utf8)
    $instIdx = $cfgLocalText.IndexOf("& (Join-Path `$PSScriptRoot 'install-portable-hooks.ps1')")
    $lastExitResetBefore = if ($instIdx -gt 0) { $cfgLocalText.LastIndexOf('$global:LASTEXITCODE = 0', $instIdx) } else { -1 }
    Assert-T595 ($instIdx -gt 0 -and $lastExitResetBefore -gt 0 -and ($instIdx - $lastExitResetBefore) -lt 120) 'configure-local.ps1 resets $global:LASTEXITCODE immediately before install-portable-hooks.ps1'

    # 9. quality-gate.ps1 emits SKIPPED + INCOMPLETE (zero PASS-PARTIAL) for unsharded -SkipRegressionSuites & delegates AST checks discovery
    $qgText = [IO.File]::ReadAllText((Join-Path $repoRoot 'scripts/quality-gate.ps1'), $utf8)
    $qgBatchText = [IO.File]::ReadAllText((Join-Path $repoRoot 'scripts/lib/QualityGateBatch.psm1'), $utf8)
    Assert-T595 ($qgText.Contains("QUALITY-GATE=INCOMPLETE") -and
        (-not $qgText.Contains("PASS-PARTIAL")) -and
        $qgText.Contains("status = 'SKIPPED'") -and
        $qgText.Contains('Assert-AllPsTestsCovered') -and
        $qgBatchText.Contains('AssignmentStatementAst') -and
        $qgBatchText.Contains('CommandAst')) 'quality-gate.ps1 reports INCOMPLETE (zero PASS-PARTIAL) on unsharded -SkipRegressionSuites and delegates AST-based checks discovery'

    Write-Output "T595-REGRESSIONS=PASS ($passed checks)"
} finally {
    if (Test-Path -LiteralPath $fixtureRoot) {
        Remove-Item -LiteralPath $fixtureRoot -Recurse -Force -ErrorAction SilentlyContinue
    }
}
