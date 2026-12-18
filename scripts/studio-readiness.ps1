#Requires -Version 7.6
[CmdletBinding()]
param(
    [string]$ProjectRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path,
    [string]$BackupsDir = '',
    [switch]$Json
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$utf8 = [Text.UTF8Encoding]::new($false, $true)
$root = (Resolve-Path -LiteralPath $ProjectRoot).Path
$projectName = Split-Path -Leaf $root
$pwsh = (Get-Process -Id $PID).Path

$pillars = [ordered]@{}

# 1. Runtime pillar
$rtMinPs = [version]'7.6.10'
$rtMinNode = [version]'22.13.0'
$rtPolicyPath = Join-Path $root 'config/runtime-support.json'
if ([IO.File]::Exists($rtPolicyPath)) {
    try {
        $rtCfg = [IO.File]::ReadAllText($rtPolicyPath, $utf8) | ConvertFrom-Json
        if ($rtCfg.powershell.minimumVersion) { $rtMinPs = [version]$rtCfg.powershell.minimumVersion }
        if ($rtCfg.node.minimumVersion) { $rtMinNode = [version]$rtCfg.node.minimumVersion }
    } catch {}
}
$nodeCmd = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
$nodeVerStr = if ($nodeCmd) { (((& $nodeCmd.Source --version) -join '').Trim() -replace '^v', '') } else { '' }
$nodeOk = ($nodeVerStr -match '\A\d+\.\d+\.\d+\z' -and ([version]$nodeVerStr -ge $rtMinNode))
$psVer = $PSVersionTable.PSVersion
$psOk = ([version]("$($psVer.Major).$($psVer.Minor).$($psVer.Patch)") -ge $rtMinPs)
$pillars['runtime'] = [ordered]@{
    status            = if ($psOk -and $nodeOk) { 'pass' } else { 'fail' }
    powershellVersion = $psVer.ToString()
    nodeVersion       = $nodeVerStr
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
    $kbRaw = @(& $pwsh -NoLogo -NoProfile -NonInteractive -File $kbScript check -ProjectRoot $root 2>&1)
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
$quarMode = 'unknown'
if ([IO.File]::Exists($lockScript)) {
    $PSNativeCommandUseErrorActionPreference = $false
    $null = @(& $pwsh -NoLogo -NoProfile -NonInteractive -File $lockScript -ProjectRoot $root 2>&1)
    if ($LASTEXITCODE -ne 0) { $scOk = $false }
}
if ($scOk -and [IO.File]::Exists($quarScript) -and $scPkgs.Count -gt 0) {
    try {
        $qOut = @(& $quarScript -PackageRoot $scPkgs)
        $qText = $qOut -join "`n"
        if ($qText -match 'mode=live_npm_config|npm release age is') { $quarMode = 'live_npm_config' }
        elseif ($qText -match 'mode=static_npmrc_only|static policy check') { $quarMode = 'static_npmrc_only' }
    } catch {
        $scOk = $false
    }
}
$pillars['supplyChain'] = [ordered]@{
    status         = if ($scOk) { 'pass' } else { 'fail' }
    quarantineMode = $quarMode
    packagesCount  = $scPkgs.Count
}

# 5. Packaging & UI bundle edition
$capPath = Join-Path $root 'config/capability-map.json'
$prodVer = 'unknown'
if ([IO.File]::Exists($capPath)) {
    try { $prodVer = [string](([IO.File]::ReadAllText($capPath, $utf8) | ConvertFrom-Json).productVersion) } catch {}
}
$uiBundled = [IO.File]::Exists((Join-Path $root 'control-center/dist/app.html'))
$pillars['packaging'] = [ordered]@{
    status         = if ($uiBundled) { 'pass' } else { 'warn' }
    productVersion = $prodVer
    edition        = if ($uiBundled) { 'full-with-ui' } else { 'shell-only' }
    uiBundled      = $uiBundled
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
        'not_initialized' { 'not_applicable' }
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

$backupSummary = [ordered]@{ checked = $false; archiveCount = 0; latestArchive = $null; hasShaSidecar = $false }
if (-not [string]::IsNullOrWhiteSpace($BackupsDir) -and [IO.Directory]::Exists($BackupsDir)) {
    $zips = @(Get-ChildItem -LiteralPath $BackupsDir -Filter 'studio-backup-*.zip' -File -ErrorAction SilentlyContinue | Sort-Object LastWriteTimeUtc -Descending)
    $latest = if ($zips.Count -gt 0) { $zips[0] } else { $null }
    $backupSummary = [ordered]@{
        checked       = $true
        archiveCount  = $zips.Count
        latestArchive = if ($latest) { $latest.Name } else { $null }
        hasShaSidecar = if ($latest) { [IO.File]::Exists("$($latest.FullName).sha256.json") } else { $false }
    }
}

$statuses = @($pillars.Values | ForEach-Object { [string]$_['status'] })
$overallStatus = if ($statuses -ccontains 'fail') {
    'blocked'
} elseif ($statuses -ccontains 'warn') {
    'attention'
} else {
    'ready'
}

$report = [pscustomobject][ordered]@{
    schemaVersion = 1
    projectName   = $projectName
    overallStatus = $overallStatus
    pillars       = $pillars
    backups       = $backupSummary
}

if ($Json) {
    $report | ConvertTo-Json -Depth 6
} else {
    Write-Output ("STUDIO-READINESS: project={0} overall={1}" -f $projectName, $overallStatus)
    foreach ($k in $pillars.Keys) {
        Write-Output ("  - {0}: {1}" -f $k, $pillars[$k]['status'])
    }
}
if ($overallStatus -ceq 'blocked') {
    exit 1
}
