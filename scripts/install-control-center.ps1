#Requires -Version 7.6
[CmdletBinding()]
param(
    [string]$PluginDir = '',
    [string]$HubRoot = '',
    [string]$V2Root = '',
    [string]$KbRoot = '',
    [string]$DevFolderRoot = '',
    [switch]$SkipNpmInstall,
    [switch]$SkipTests
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$utf8NoBom = [Text.UTF8Encoding]::new($false, $true)
$repoRoot = Split-Path -Parent $PSScriptRoot
$sourceDir = Join-Path $repoRoot 'control-center'

if (-not [IO.Directory]::Exists($sourceDir)) {
    throw "CONTROL_CENTER_SOURCE_NOT_FOUND:$sourceDir"
}

if ([string]::IsNullOrWhiteSpace($PluginDir)) {
    $homeRoot = if (-not [string]::IsNullOrWhiteSpace($env:USERPROFILE)) { $env:USERPROFILE } else { [Environment]::GetFolderPath('UserProfile') }
    $PluginDir = Join-Path (Join-Path (Join-Path (Join-Path $homeRoot '.gemini') 'config') 'plugins') 'df-control-center'
}

if ([string]::IsNullOrWhiteSpace($V2Root)) {
    $v2Parent = Split-Path -Parent $repoRoot
    if ((Split-Path -Leaf $v2Parent) -ceq '.worktrees') {
        $candidateMain = Join-Path $v2Parent 'main'
        $V2Root = if ([IO.Directory]::Exists($candidateMain)) { $candidateMain } else { $repoRoot }
    } else {
        $V2Root = $repoRoot
    }
}

if ([string]::IsNullOrWhiteSpace($DevFolderRoot)) {
    $v2Container = Split-Path -Parent $V2Root
    $parentGuess = Split-Path -Parent $v2Container
    if ((Split-Path -Leaf $parentGuess) -ceq 'Development folder V.2') {
        $DevFolderRoot = Split-Path -Parent $parentGuess
    } else {
        $DevFolderRoot = Split-Path -Parent (Split-Path -Parent $V2Root)
    }
}

if ([string]::IsNullOrWhiteSpace($KbRoot) -or -not [IO.Directory]::Exists($KbRoot)) {
    $kbCandidate = Join-Path $DevFolderRoot 'Knowledge_Base'
    if ([IO.Directory]::Exists($kbCandidate)) {
        $KbRoot = $kbCandidate
    } else {
        $workspaceTop = Split-Path -Parent $DevFolderRoot
        $siblingKb = @(Get-ChildItem -LiteralPath $workspaceTop -Directory -ErrorAction SilentlyContinue | ForEach-Object {
            $cand = Join-Path $_.FullName 'KB'
            if ([IO.Directory]::Exists((Join-Path $cand '.git')) -and [IO.Directory]::Exists((Join-Path $cand 'knowledge'))) { $cand }
        })
        if ($siblingKb.Count -gt 0) { $KbRoot = $siblingKb[0] }
    }
}

if ([string]::IsNullOrWhiteSpace($HubRoot)) {
    $hubSubDirs = @(Get-ChildItem -LiteralPath $DevFolderRoot -Directory -ErrorAction SilentlyContinue | ForEach-Object {
        $candidate = Join-Path $_.FullName '_RELEASE_V318_HUB'
        if ([IO.File]::Exists((Join-Path $candidate 'Invoke-AutoOrchestrator.ps1'))) { $candidate }
    })
    if ($hubSubDirs.Count -gt 0) {
        $HubRoot = $hubSubDirs[0]
    }
}

[void][IO.Directory]::CreateDirectory($PluginDir)

$itemsToCopy = @(
    'plugin.json',
    'mcp_config.json',
    'package.json',
    'capabilities.json',
    'providers-catalog.json',
    'pricing-catalog.json',
    'assets',
    'scripts',
    'src',
    'test'
)

foreach ($rel in $itemsToCopy) {
    $srcPath = Join-Path $sourceDir $rel
    $dstPath = Join-Path $PluginDir $rel
    if (-not (Test-Path -LiteralPath $srcPath)) { continue }
    if (Test-Path -LiteralPath $srcPath -PathType Container) {
        if (Test-Path -LiteralPath $dstPath) {
            Remove-Item -LiteralPath $dstPath -Recurse -Force
        }
        Copy-Item -LiteralPath $srcPath -Destination $dstPath -Recurse -Force
    } else {
        Copy-Item -LiteralPath $srcPath -Destination $dstPath -Force
    }
}

$extManifestSrc = Join-Path (Join-Path (Join-Path $repoRoot 'config') 'control-center') 'extensions.json'
if (Test-Path -LiteralPath $extManifestSrc -PathType Leaf) {
    Copy-Item -LiteralPath $extManifestSrc -Destination (Join-Path $PluginDir 'default-extensions.json') -Force
}

$rootsPayload = [ordered]@{
    schemaVersion = 1
    deployedAtUtc = [DateTimeOffset]::UtcNow.ToString('o')
    hubRoot       = $HubRoot
    v2Root        = $V2Root
    kbRoot        = $KbRoot
    devFolderRoot = $DevFolderRoot
} | ConvertTo-Json -Depth 4
[IO.File]::WriteAllText((Join-Path $PluginDir 'runtime-roots.json'), ($rootsPayload.Replace("`r`n", "`n") + "`n"), $utf8NoBom)

# Snapshot non-sensitive Antigravity LS model catalog & plan quota info if LS env vars are active
if (-not [string]::IsNullOrWhiteSpace($env:ANTIGRAVITY_LS_ADDRESS) -and -not [string]::IsNullOrWhiteSpace($env:ANTIGRAVITY_CSRF_TOKEN)) {
    try {
        $headers = @{
            'Content-Type'      = 'application/json'
            'x-codeium-csrf-token' = $env:ANTIGRAVITY_CSRF_TOKEN
        }
        $mcResp = Invoke-RestMethod -Uri ("http://{0}/exa.language_server_pb.LanguageServerService/GetCascadeModelConfigData" -f $env:ANTIGRAVITY_LS_ADDRESS) `
            -Method Post -Headers $headers -Body '{}' -TimeoutSec 3
        $usResp = Invoke-RestMethod -Uri ("http://{0}/exa.language_server_pb.LanguageServerService/GetUserStatus" -f $env:ANTIGRAVITY_LS_ADDRESS) `
            -Method Post -Headers $headers -Body '{}' -TimeoutSec 3

        $models = @()
        foreach ($m in @($mcResp.clientModelConfigs)) {
            $moa = $m.PSObject.Properties['modelOrAlias']?.Value
            $aliasProp = if ($null -ne $moa) { $moa.PSObject.Properties['alias']?.Value } else { $null }
            $modelProp = if ($null -ne $moa) { $moa.PSObject.Properties['model']?.Value } else { $null }
            $lbl = [string]($m.PSObject.Properties['label']?.Value)
            $idVal = if (-not [string]::IsNullOrWhiteSpace([string]$aliasProp)) { [string]$aliasProp } elseif (-not [string]::IsNullOrWhiteSpace([string]$modelProp)) { [string]$modelProp } else { $lbl }
            $qi = $m.PSObject.Properties['quotaInfo']?.Value
            $models += [ordered]@{
                id             = $idVal
                label          = $lbl
                supportsImages = [bool]($m.PSObject.Properties['supportsImages']?.Value)
                quotaInfo      = if ($null -ne $qi) {
                    [ordered]@{
                        remainingFraction = [double]($qi.PSObject.Properties['remainingFraction']?.Value)
                        resetTime         = [string]($qi.PSObject.Properties['resetTime']?.Value)
                    }
                } else { $null }
            }
        }

        $ps = $usResp.userStatus.PSObject.Properties['planStatus']?.Value
        $pi = if ($null -ne $ps) { $ps.PSObject.Properties['planInfo']?.Value } else { $null }
        $planSummary = if ($null -ne $ps -and $null -ne $pi) {
            [ordered]@{
                planName               = [string]($pi.PSObject.Properties['planName']?.Value)
                teamsTier              = [string]($pi.PSObject.Properties['teamsTier']?.Value)
                monthlyPromptCredits   = [int]($pi.PSObject.Properties['monthlyPromptCredits']?.Value)
                availablePromptCredits = [int]($ps.PSObject.Properties['availablePromptCredits']?.Value)
                monthlyFlowCredits     = [int]($pi.PSObject.Properties['monthlyFlowCredits']?.Value)
                availableFlowCredits   = [int]($ps.PSObject.Properties['availableFlowCredits']?.Value)
                maxNumChatInputTokens  = [int]($pi.PSObject.Properties['maxNumChatInputTokens']?.Value)
            }
        } else { $null }

        $snapshotJson = [ordered]@{
            capturedAtUtc = [DateTimeOffset]::UtcNow.ToString('o')
            planStatus    = $planSummary
            models        = $models
        } | ConvertTo-Json -Depth 6
        [IO.File]::WriteAllText((Join-Path $PluginDir 'runtime-antigravity-models.json'), ($snapshotJson.Replace("`r`n", "`n") + "`n"), $utf8NoBom)
    } catch {
        Write-Warning ("Antigravity LS catalog snapshot skipped: " + $_.Exception.Message)
    }
}

Push-Location -LiteralPath $PluginDir
try {
    if (-not $SkipNpmInstall -or -not (Test-Path -LiteralPath (Join-Path $PluginDir 'node_modules'))) {
        & npm install --no-fund --no-audit
        if ($LASTEXITCODE -ne 0) { throw "NPM_INSTALL_FAILED:$LASTEXITCODE" }
    }
    & npm run build
    if ($LASTEXITCODE -ne 0) { throw "UI_BUILD_FAILED:$LASTEXITCODE" }

    if (-not $SkipTests) {
        & npm test
        if ($LASTEXITCODE -ne 0) { throw "CONTROL_CENTER_TESTS_FAILED:$LASTEXITCODE" }
    }
} finally {
    Pop-Location
}

Write-Output ("DF_CONTROL_CENTER_DEPLOYED: {0}" -f $PluginDir)
