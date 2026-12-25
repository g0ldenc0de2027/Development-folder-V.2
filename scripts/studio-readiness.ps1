#Requires -Version 7.6
[CmdletBinding()]
param(
    [string]$ProjectRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path,
    [string]$BackupsDir = '',
    [ValidateSet('auto', 'full-with-ui', 'shell-only', 'minimal')][string]$Profile = 'auto',
    [switch]$Json
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$utf8 = [Text.UTF8Encoding]::new($false, $true)
$root = (Resolve-Path -LiteralPath $ProjectRoot).Path
$projectName = Split-Path -Leaf $root
$pwsh = (Get-Process -Id $PID).Path

$uiBundlePath = Join-Path $root 'control-center/dist/app.html'
$ccPkgPath = Join-Path $root 'control-center/package.json'
$desktopMainPath = Join-Path $root 'desktop/src/main.mjs'
$resolvedProfile = if ($Profile -ne 'auto') {
    $Profile
} elseif ([IO.File]::Exists($uiBundlePath)) {
    'full-with-ui'
} elseif ([IO.File]::Exists($desktopMainPath)) {
    'shell-only'
} else {
    'full-with-ui'
}
$isMinimal = ($resolvedProfile -ceq 'minimal')
if ($isMinimal) {
    $requiredPillars = @('runtime')
} else {
    $requiredPillars = @('runtime', 'worktrees', 'knowledge', 'supplyChain', 'packaging', 'arbiter')
}

$pillars = [ordered]@{}
$provenance = [ordered]@{
    profileRequested = $Profile
    profileResolved  = $resolvedProfile
    runtimePolicy    = 'missing'
    capabilityMap    = 'missing'
    uiBundle         = if ([IO.File]::Exists($uiBundlePath)) { 'control-center/dist/app.html' } else { 'missing' }
}

# 1. Runtime pillar
$rtMinPs = [version]'7.6.10'
$rtMinNode = [version]'22.13.0'
$rtPolicyPath = Join-Path $root 'config/runtime-support.json'
$rtPolicyOk = $false
if ([IO.File]::Exists($rtPolicyPath)) {
    try {
        $rtCfg = [IO.File]::ReadAllText($rtPolicyPath, $utf8) | ConvertFrom-Json
        if ($rtCfg.powershell.minimumVersion -and $rtCfg.node.minimumVersion) {
            $rtMinPs = [version]$rtCfg.powershell.minimumVersion
            $rtMinNode = [version]$rtCfg.node.minimumVersion
            $rtPolicyOk = $true
            $provenance['runtimePolicy'] = 'config/runtime-support.json'
        } else {
            $provenance['runtimePolicy'] = 'invalid'
        }
    } catch {
        $provenance['runtimePolicy'] = 'invalid'
    }
}
$nodeCmd = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
$nodeVerStr = if ($nodeCmd) { (((& $nodeCmd.Source --version) -join '').Trim() -replace '^v', '') } else { '' }
$nodeOk = ($nodeVerStr -match '\A\d+\.\d+\.\d+\z' -and ([version]$nodeVerStr -ge $rtMinNode))
$psVer = $PSVersionTable.PSVersion
$psOk = ([version]("$($psVer.Major).$($psVer.Minor).$($psVer.Patch)") -ge $rtMinPs)
$runtimePass = $psOk -and $nodeOk -and ($isMinimal -or $rtPolicyOk)
$pillars['runtime'] = [ordered]@{
    status            = if ($runtimePass) { 'pass' } else { 'fail' }
    powershellVersion = $psVer.ToString()
    nodeVersion       = $nodeVerStr
    policySource      = $provenance['runtimePolicy']
}

# 2. Worktree governance audit
$wtScript = Join-Path $root 'scripts/task-worktree-audit.ps1'
if ([IO.File]::Exists($wtScript)) {
    $PSNativeCommandUseErrorActionPreference = $false
    $wtOut = @(& $pwsh -NoLogo -NoProfile -NonInteractive -File $wtScript -Mode Audit -RepositoryRoot $root 2>&1)
    $wtOk = ($LASTEXITCODE -eq 0)
    $pillars['worktrees'] = [ordered]@{
        status = if ($wtOk) { 'pass' } else { 'warn' }
        detail = if ($wtOk) { 'WORKTREE-AUDIT=PASS' } else { 'Worktree audit reported uncommitted or policy drift.' }
    }
} else {
    $pillars['worktrees'] = [ordered]@{ status = 'not_applicable'; detail = 'task-worktree-audit.ps1 not present' }
}

# 3. Knowledge base integrity
$kbScript = Join-Path $root 'scripts/kb.ps1'
if ([IO.File]::Exists($kbScript)) {
    $PSNativeCommandUseErrorActionPreference = $false
    $kbRaw = @(& $pwsh -NoLogo -NoProfile -NonInteractive -File $kbScript check -ProjectRoot $root -AllowSchema2 2>&1)
    $kbExit = $LASTEXITCODE
    $kbJson = try { ($kbRaw -join "`n") | ConvertFrom-Json -AsHashtable } catch { $null }
    $kbInt = if ($kbJson -and $kbJson['result']) { [string]$kbJson['result']['integrity'] } else { 'unknown' }
    $pillars['knowledge'] = [ordered]@{
        status    = if ($kbExit -eq 0 -and $kbInt -ceq 'pass') { 'pass' } else { 'fail' }
        integrity = $kbInt
        records   = if ($kbJson -and $kbJson['result'] -and $kbJson['result'].ContainsKey('records')) { [int]$kbJson['result']['records'] } else { $null }
    }
} else {
    $pillars['knowledge'] = [ordered]@{ status = 'not_applicable'; integrity = 'missing_script'; records = $null }
}

# 4. Supply chain lockfiles + quarantine
$lockScript = Join-Path $root 'scripts/verify-npm-lockfiles.ps1'
$quarScript = Join-Path $root 'scripts/verify-npm-quarantine.ps1'
$scPkgs = @(@('desktop', 'orchestrator', 'control-center') | ForEach-Object { Join-Path $root $_ } | Where-Object { [IO.Directory]::Exists($_) })
$scOk = $true
$scMissing = [Collections.Generic.List[string]]::new()
$quarMode = 'unknown'
if ([IO.File]::Exists($lockScript)) {
    $PSNativeCommandUseErrorActionPreference = $false
    $null = @(& $pwsh -NoLogo -NoProfile -NonInteractive -File $lockScript -ProjectRoot $root 2>&1)
    if ($LASTEXITCODE -ne 0) { $scOk = $false }
} else {
    $scMissing.Add('verify-npm-lockfiles.ps1')
    if (-not $isMinimal) { $scOk = $false }
}
if ([IO.File]::Exists($quarScript)) {
    if ($scPkgs.Count -gt 0) {
        try {
            $qOut = @(& $quarScript -PackageRoot $scPkgs)
            $qText = $qOut -join "`n"
            if ($qText -match 'mode=live_npm_config|npm release age is') { $quarMode = 'live_npm_config' }
            elseif ($qText -match 'mode=static_npmrc_only|static policy check') { $quarMode = 'static_npmrc_only' }
        } catch {
            $scOk = $false
        }
    } else {
        if (-not $isMinimal) { $scOk = $false }
    }
} else {
    $scMissing.Add('verify-npm-quarantine.ps1')
    if (-not $isMinimal) { $scOk = $false }
}
if (-not $isMinimal -and ($scPkgs.Count -eq 0 -or $quarMode -ceq 'unknown')) {
    $scOk = $false
}
$pillars['supplyChain'] = [ordered]@{
    status         = if ($scOk) { 'pass' } else { 'fail' }
    quarantineMode = $quarMode
    packagesCount  = $scPkgs.Count
    missingChecks  = $scMissing.ToArray()
}

# 5. Packaging & UI bundle edition + Desktop transport smoke
$capPath = Join-Path $root 'config/capability-map.json'
$prodVer = 'unknown'
if ([IO.File]::Exists($capPath)) {
    try {
        $v = [string](([IO.File]::ReadAllText($capPath, $utf8) | ConvertFrom-Json).productVersion)
        if (-not [string]::IsNullOrWhiteSpace($v)) {
            $prodVer = $v.Trim()
            $provenance['capabilityMap'] = 'config/capability-map.json'
        } else {
            $provenance['capabilityMap'] = 'invalid'
        }
    } catch {
        $provenance['capabilityMap'] = 'invalid'
    }
}
$uiBundled = [IO.File]::Exists($uiBundlePath)
$uiValid = $false
$uiReason = 'missing'
function Get-ReadinessFileSha256Lower([string]$FilePath) {
    $sha = [Security.Cryptography.SHA256]::Create()
    $fs = [IO.File]::OpenRead($FilePath)
    try {
        return [BitConverter]::ToString($sha.ComputeHash($fs)).Replace('-', '').ToLowerInvariant()
    } finally {
        $fs.Dispose()
        $sha.Dispose()
    }
}

$tokensManifestPath = Join-Path $root 'control-center/design-system/dist/tokens.manifest.json'
$dsRootDir = Join-Path $root 'control-center/design-system'
$dsDistDir = Join-Path $dsRootDir 'dist'
$tokensManifestOk = $false
$tokensReason = 'missing_or_invalid_tokens_manifest'
if ([IO.File]::Exists($tokensManifestPath)) {
    try {
        $tm = [IO.File]::ReadAllText($tokensManifestPath, $utf8) | ConvertFrom-Json
        if ($null -ne $tm -and $null -ne $tm.outputs -and $null -ne $tm.outputs.'df-tokens.css') {
            $allOutputsOk = $true
            $dsDistFull = ([IO.Path]::GetFullPath($dsDistDir)).TrimEnd([IO.Path]::DirectorySeparatorChar) + [IO.Path]::DirectorySeparatorChar
            foreach ($prop in @($tm.outputs.PSObject.Properties)) {
                $relOut = [string]$prop.Name
                if ([string]::IsNullOrWhiteSpace($relOut) -or $relOut -match '(^|[\\/])\.\.([\\/]|$)' -or [IO.Path]::IsPathRooted($relOut) -or $relOut.Contains(':')) {
                    $allOutputsOk = $false; break
                }
                $outFull = [IO.Path]::GetFullPath((Join-Path $dsDistDir $relOut))
                if (-not $outFull.StartsWith($dsDistFull, [StringComparison]::OrdinalIgnoreCase) -or -not [IO.File]::Exists($outFull)) {
                    $allOutputsOk = $false; $tokensReason = 'missing_design_token_output'; break
                }
                $expectedHash = if ($null -ne $prop.Value -and $null -ne $prop.Value.PSObject.Properties['sha256']) { [string]$prop.Value.sha256 } elseif ($null -ne $prop.Value -and $null -ne $prop.Value.PSObject.Properties['hash']) { [string]$prop.Value.hash } else { '' }
                if ($expectedHash.Trim() -notmatch '\A[0-9a-fA-F]{64}\z') {
                    $allOutputsOk = $false; $tokensReason = 'missing_or_invalid_tokens_manifest'; break
                }
                $actualHash = Get-ReadinessFileSha256Lower $outFull
                if ($actualHash -ine $expectedHash.Trim()) {
                    $allOutputsOk = $false; $tokensReason = 'stale_design_tokens'; break
                }
            }
            if ($allOutputsOk -and $null -ne $tm.PSObject.Properties['inputs'] -and $null -ne $tm.inputs) {
                $dsRootFull = ([IO.Path]::GetFullPath($dsRootDir)).TrimEnd([IO.Path]::DirectorySeparatorChar) + [IO.Path]::DirectorySeparatorChar
                foreach ($inProp in @($tm.inputs.PSObject.Properties)) {
                    $relIn = [string]$inProp.Name
                    if ([string]::IsNullOrWhiteSpace($relIn) -or $relIn -match '(^|[\\/])\.\.([\\/]|$)' -or [IO.Path]::IsPathRooted($relIn) -or $relIn.Contains(':')) {
                        $allOutputsOk = $false; $tokensReason = 'stale_design_tokens'; break
                    }
                    $inFull = [IO.Path]::GetFullPath((Join-Path $dsRootDir $relIn))
                    if (-not $inFull.StartsWith($dsRootFull, [StringComparison]::OrdinalIgnoreCase) -or -not [IO.File]::Exists($inFull)) {
                        $allOutputsOk = $false; $tokensReason = 'stale_design_tokens'; break
                    }
                    $expIn = if ($null -ne $inProp.Value -and $null -ne $inProp.Value.PSObject.Properties['sha256']) { [string]$inProp.Value.sha256 } else { '' }
                    if ($expIn.Trim() -notmatch '\A[0-9a-fA-F]{64}\z') {
                        $allOutputsOk = $false; $tokensReason = 'missing_or_invalid_tokens_manifest'; break
                    }
                    $actIn = Get-ReadinessFileSha256Lower $inFull
                    if ($actIn -ine $expIn.Trim()) {
                        $allOutputsOk = $false; $tokensReason = 'stale_design_tokens'; break
                    }
                }
            }
            if ($allOutputsOk) {
                $manifestMtime = (Get-Item -LiteralPath $tokensManifestPath -Force).LastWriteTimeUtc
                $tokensCssPath = Join-Path $dsDistDir 'df-tokens.css'
                $refMtime = if ([IO.File]::Exists($tokensCssPath)) {
                    $cssM = (Get-Item -LiteralPath $tokensCssPath -Force).LastWriteTimeUtc
                    if ($cssM -lt $manifestMtime) { $cssM } else { $manifestMtime }
                } else { $manifestMtime }
                foreach ($srcSub in @('src', 'tokens')) {
                    $srcDir = Join-Path $dsRootDir $srcSub
                    if ([IO.Directory]::Exists($srcDir)) {
                        $newestSrc = Get-ChildItem -LiteralPath $srcDir -Recurse -File -ErrorAction SilentlyContinue | Sort-Object LastWriteTimeUtc -Descending | Select-Object -First 1
                        if ($null -ne $newestSrc -and $newestSrc.LastWriteTimeUtc -gt $refMtime) {
                            $allOutputsOk = $false; $tokensReason = 'stale_design_tokens'; break
                        }
                    }
                }
            }
            $tokensManifestOk = $allOutputsOk
        }
    } catch {
        $tokensManifestOk = $false
        $tokensReason = 'missing_or_invalid_tokens_manifest'
    }
}
if ($uiBundled) {
    $uiInfo = Get-Item -LiteralPath $uiBundlePath -Force
    if ($uiInfo.Length -lt 1024) {
        $uiReason = 'empty_or_truncated'
    } else {
        $uiText = [IO.File]::ReadAllText($uiBundlePath, $utf8)
        $hasDoctype = $uiText -match '(?i)<!doctype\s+html'
        $hasRoot = $uiText.Contains('id="app-root"')
        $hasCsp = $uiText.Contains('http-equiv="Content-Security-Policy"')
        $hasScript = $uiText -match '(?i)<script\s+type="module"'
        $hasPlaceholders = $uiText.Contains('/*__INLINE_JS__*/') -or $uiText.Contains('/*__INLINE_CSS__*/')
        if (-not ($hasDoctype -and $hasRoot -and $hasCsp -and $hasScript) -or $hasPlaceholders) {
            $uiReason = 'invalid_bundle_markup'
        } elseif (-not $tokensManifestOk) {
            $uiReason = $tokensReason
        } else {
            $uiStale = $false
            foreach ($uiSrcRel in @('control-center/src/ui', 'control-center/design-system/tokens', 'control-center/design-system/src')) {
                $uiSrcDir = Join-Path $root $uiSrcRel
                if ([IO.Directory]::Exists($uiSrcDir)) {
                    $newestUi = Get-ChildItem -LiteralPath $uiSrcDir -Recurse -File -ErrorAction SilentlyContinue | Sort-Object LastWriteTimeUtc -Descending | Select-Object -First 1
                    if ($null -ne $newestUi -and $newestUi.LastWriteTimeUtc -gt $uiInfo.LastWriteTimeUtc) {
                        $uiStale = $true; break
                    }
                }
            }
            if ($uiStale) {
                $uiReason = 'stale_ui_bundle'
            } else {
                $uiValid = $true
                $uiReason = 'valid'
            }
        }
    }
}

$transportCheck = 'not_applicable'
$transportReason = 'not_applicable'
if ($resolvedProfile -ceq 'full-with-ui') {
    if (-not $uiValid) {
        $transportCheck = 'fail'
        $transportReason = $uiReason
    } elseif (-not $nodeCmd) {
        $transportCheck = 'fail'
        $transportReason = 'node_unavailable'
    } elseif (-not [IO.File]::Exists($desktopMainPath)) {
        $transportCheck = 'fail'
        $transportReason = 'missing_desktop_main'
    }
}
if ($resolvedProfile -ceq 'full-with-ui' -and $uiValid -and $nodeCmd -and [IO.File]::Exists($desktopMainPath)) {
    $smokeDir = Join-Path ([IO.Path]::GetTempPath()) ('df-rdy-smoke-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
    [void][IO.Directory]::CreateDirectory($smokeDir)
    try {
        $smokeJs = @'
import { pathToFileURL } from 'node:url';
const [mainPath, bundlePath, dataDir] = process.argv.slice(2);
const mod = await import(pathToFileURL(mainPath).href);
const srv = mod.createDesktopServer({ dataRoot: dataDir, uiBundlePath: bundlePath });
await srv.listen();
try {
  const base = `http://${srv.host}:${srv.port}`;
  const unauth = await fetch(base + '/');
  if (unauth.status !== 401) throw new Error('UNAUTH_' + unauth.status);
  const launch = await fetch(srv.launchUrl, { redirect: 'manual' });
  if (launch.status !== 303) throw new Error('LAUNCH_' + launch.status);
  const cookie = (launch.headers.get('set-cookie') || '').split(';')[0];
  if (!cookie.startsWith('df_desktop_sid=')) throw new Error('COOKIE_MISSING');
  const page = await fetch(base + '/', { headers: { Cookie: cookie } });
  if (page.status !== 200) throw new Error('PAGE_' + page.status);
  const html = await page.text();
  if (!html.includes('name="df-desktop-runtime"')) throw new Error('META_MISSING');
  const m = html.match(/name="df-desktop-csrf"\s+content="([^"]+)"/i);
  if (!m) throw new Error('CSRF_MISSING');
  const tool = await fetch(base + '/api/ui/tool', {
    method: 'POST',
    headers: { Cookie: cookie, 'X-DF-CSRF': m[1], 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'app_get_dashboard', arguments: { skipPrFetch: true } }),
  });
  if (tool.status !== 200) throw new Error('TOOL_' + tool.status);
  const payload = await tool.json();
  const mods = payload?.structuredContent?.modules || payload?.structuredContent?.dashboard?.modules;
  if (!Array.isArray(mods) || mods.length === 0) throw new Error('DASHBOARD_EMPTY');
  console.log('TRANSPORT_SMOKE=PASS');
} finally {
  await srv.close();
}
'@
        $smokeFile = Join-Path $smokeDir 'smoke.mjs'
        [IO.File]::WriteAllText($smokeFile, $smokeJs, $utf8)
        $PSNativeCommandUseErrorActionPreference = $false
        $smokeOut = @(& $nodeCmd.Source --disable-warning=ExperimentalWarning $smokeFile $desktopMainPath $uiBundlePath $smokeDir 2>&1)
        if ($LASTEXITCODE -eq 0 -and ($smokeOut -join "`n") -match 'TRANSPORT_SMOKE=PASS') {
            $transportCheck = 'pass'
            $transportReason = 'pass'
        } else {
            $transportCheck = 'fail'
            $transportReason = 'transport_smoke_failed'
        }
    } catch {
        $transportCheck = 'fail'
        $transportReason = 'transport_smoke_error'
    } finally {
        Remove-Item -LiteralPath $smokeDir -Recurse -Force -ErrorAction SilentlyContinue
    }
}

$verOk = ($prodVer -cne 'unknown' -and -not [string]::IsNullOrWhiteSpace($prodVer))
$pkgStatus = if ($isMinimal) {
    'pass'
} elseif ($resolvedProfile -ceq 'full-with-ui') {
    if ($verOk -and $uiValid -and ($transportCheck -ceq 'pass')) { 'pass' } else { 'fail' }
} else {
    if (-not $verOk) { 'fail' } elseif ($uiValid) { 'pass' } else { 'warn' }
}
$pillars['packaging'] = [ordered]@{
    status          = $pkgStatus
    productVersion  = $prodVer
    edition         = if ($uiValid) { 'full-with-ui' } elseif ($uiBundled) { 'invalid-ui' } else { 'shell-only' }
    uiBundled       = $uiBundled
    uiValid         = $uiValid
    uiReason        = $uiReason
    transportCheck  = $transportCheck
    transportReason = $transportReason
}

# 6. ARBITER ledger doctor
$orchCli = Join-Path $root 'orchestrator/src/cli.mjs'
if ($nodeCmd -and [IO.File]::Exists($orchCli)) {
    $PSNativeCommandUseErrorActionPreference = $false
    $docRaw = @(& $nodeCmd.Source --disable-warning=ExperimentalWarning $orchCli doctor --project-root $root --json 2>&1)
    $docExit = $LASTEXITCODE
    $docObj = try { ($docRaw -join "`n") | ConvertFrom-Json -AsHashtable } catch { $null }
    $docState = if ($docObj -and $docObj.ContainsKey('status')) { [string]$docObj['status'] } else { 'error' }
    $pStatus = switch ($docState) {
        'healthy'         { 'pass' }
        'not_initialized' { 'warn' }
        'degraded'        { 'warn' }
        default           { 'fail' }
    }
    if ($docExit -eq 2 -or $docState -ceq 'corrupt') { $pStatus = 'fail' }
    $pillars['arbiter'] = [ordered]@{
        status = $pStatus
        state  = $docState
    }
} else {
    $pillars['arbiter'] = [ordered]@{ status = 'not_applicable'; state = 'cli_unavailable' }
}

$resolvedBackupsDir = $BackupsDir
if ([string]::IsNullOrWhiteSpace($resolvedBackupsDir) -and -not [string]::IsNullOrWhiteSpace($env:DF_BACKUPS_DIR)) {
    $resolvedBackupsDir = $env:DF_BACKUPS_DIR
}
if ([string]::IsNullOrWhiteSpace($resolvedBackupsDir)) {
    $wsRootsPaths = @()
    if (-not [string]::IsNullOrWhiteSpace($env:DF_WORKSPACE_ROOTS_PATH)) { $wsRootsPaths += $env:DF_WORKSPACE_ROOTS_PATH }
    if ($env:USERPROFILE) { $wsRootsPaths += (Join-Path $env:USERPROFILE '.gemini\antigravity\plugin_data\df-control-center\workspace-roots.json') }
    foreach ($wsFile in $wsRootsPaths) {
        if (-not [IO.File]::Exists($wsFile)) { continue }
        try {
            $wsJson = [IO.File]::ReadAllText($wsFile, $utf8) | ConvertFrom-Json -AsHashtable
            if ($wsJson -and $wsJson.ContainsKey('backupsDir') -and -not [string]::IsNullOrWhiteSpace([string]$wsJson['backupsDir'])) {
                $resolvedBackupsDir = ([string]$wsJson['backupsDir']).Trim()
                break
            }
            if ($wsJson -and $wsJson.ContainsKey('devFolderRoot') -and -not [string]::IsNullOrWhiteSpace([string]$wsJson['devFolderRoot'])) {
                $candBackups = Join-Path ([string]$wsJson['devFolderRoot']).Trim() 'Backups'
                if ([IO.Directory]::Exists($candBackups)) {
                    $resolvedBackupsDir = $candBackups
                    break
                }
            }
        } catch {}
    }
}
if ([string]::IsNullOrWhiteSpace($resolvedBackupsDir)) {
    $wtParent = Split-Path -Parent $root
    if ((Split-Path -Leaf $wtParent) -ieq '.worktrees') {
        $devParent = Split-Path -Parent (Split-Path -Parent $wtParent)
        $candSibling = Join-Path $devParent 'Backups'
        if ([IO.Directory]::Exists($candSibling)) {
            $resolvedBackupsDir = $candSibling
        }
    }
}

$backupSummary = [ordered]@{ checked = $false; archiveCount = 0; latestArchive = $null; hasShaSidecar = $false }
if (-not [string]::IsNullOrWhiteSpace($resolvedBackupsDir) -and [IO.Directory]::Exists($resolvedBackupsDir)) {
    $zips = @(Get-ChildItem -LiteralPath $resolvedBackupsDir -Filter 'studio-backup-*.zip' -File -ErrorAction SilentlyContinue | Sort-Object LastWriteTimeUtc -Descending)
    $latest = if ($zips.Count -gt 0) { $zips[0] } else { $null }
    $backupSummary = [ordered]@{
        checked       = $true
        archiveCount  = $zips.Count
        latestArchive = if ($latest) { $latest.Name } else { $null }
        hasShaSidecar = if ($latest) { [IO.File]::Exists("$($latest.FullName).sha256.json") } else { $false }
    }
}

$hasBlock = $false
$hasWarn = $false
foreach ($pKey in $pillars.Keys) {
    $st = [string]$pillars[$pKey]['status']
    $isReq = $requiredPillars -ccontains $pKey
    if ($st -ceq 'fail' -and ($isReq -or -not $isMinimal)) { $hasBlock = $true }
    elseif ($isReq -and $st -ceq 'not_applicable') { $hasBlock = $true }
    elseif ($isReq -and $st -ceq 'warn') { $hasWarn = $true }
}
$overallStatus = if ($hasBlock) {
    'blocked'
} elseif ($hasWarn) {
    'attention'
} else {
    'ready'
}

$report = [pscustomobject][ordered]@{
    schemaVersion   = 1
    projectName     = $projectName
    profile         = $resolvedProfile
    requiredPillars = @($requiredPillars)
    overallStatus   = $overallStatus
    provenance      = $provenance
    pillars         = $pillars
    backups         = $backupSummary
}

if ($Json) {
    $report | ConvertTo-Json -Depth 6
} else {
    Write-Output ("STUDIO-READINESS: project={0} profile={1} overall={2}" -f $projectName, $resolvedProfile, $overallStatus)
    foreach ($k in $pillars.Keys) {
        Write-Output ("  - {0}: {1}" -f $k, $pillars[$k]['status'])
    }
}
if ($overallStatus -ceq 'blocked') {
    exit 1
}
