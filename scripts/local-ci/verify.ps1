#requires -Version 7.4
[CmdletBinding()]
param(
  [Parameter(Mandatory)][ValidatePattern('^[0-9a-f]{40}$')][string]$Revision,
  [switch]$Diagnostic
)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$root = (Resolve-Path (Join-Path $PSScriptRoot '../../..')).Path
$head = git -C $root rev-parse HEAD
if ($head -cne $Revision) { throw 'Expected the reviewed HEAD commit' }
if ($env:GITHUB_ACTIONS -or $env:GIT_DIR -or $env:GIT_WORK_TREE) { throw 'Use an independent local shell' }
$run = Join-Path $PSScriptRoot ('runs/'+$Revision.Substring(0,12)+'-'+[guid]::NewGuid().ToString('N').Substring(0,8))
$null = New-Item -ItemType Directory -Path $run
$work = Join-Path ([IO.Path]::GetTempPath()) ('radar-ci-'+[guid]::NewGuid())
Write-Output "Evidence $run"
Write-Output ("LOCAL_RUN_ID="+(Split-Path -Leaf $run))
$summary = [ordered]@{revision=$Revision;platform=[Environment]::OSVersion.Platform.ToString();result='FAIL';stage='checkout';started=[datetime]::UtcNow}
$old = @{}
$oldPath=$env:PATH
foreach ($name in 'RADAR_EXPECTED_SHA','RADAR_SOURCE_SHA','RADAR_CI_SCOPE','RADAR_TRACEABILITY_EVIDENCE','RADAR_CI_EVIDENCE','npm_config_cache','TEMP','TMP') {
  $old[$name]=[Environment]::GetEnvironmentVariable($name)
}
try {
  $null=New-Item -ItemType Directory -Path $work
  $checkout=Join-Path $work 'repo'
  git clone --quiet --no-hardlinks --no-checkout --single-branch -- $root $checkout
  Push-Location -LiteralPath $checkout
  try {
    git remote remove origin
    git checkout --quiet --detach $Revision
    if ((git rev-parse HEAD) -cne $Revision -or (git status --porcelain)) { throw 'Checkout mismatch' }
    $summary.stage='toolchain'
    $summary.expectedNode=(Get-Content .node-version -Raw).Trim()
    if (!$Diagnostic -and $IsWindows -and $summary.expectedNode -eq '24.22.1' -and (node -p 'process.versions.node') -ne $summary.expectedNode) {
      $zip=Join-Path $PSScriptRoot 'tools/node-v24.22.1-win-x64.zip'
      if ((Get-FileHash -LiteralPath $zip).Hash -ne 'D2046D28C2C3DCD211AC5145C0BF30E2047EF9DFB306693C8C6E2ECCD8B95FA5') {throw 'Node checksum mismatch'}
      Expand-Archive -LiteralPath $zip -DestinationPath $work
      $portable=Join-Path $work 'node-v24.22.1-win-x64'
      $env:PATH="$portable;$oldPath"
    }
    $summary.node=node -p 'process.versions.node'
    $summary.npm=npm --version
    if ($summary.node -ne $summary.expectedNode -and (!$Diagnostic -or $summary.node -notmatch '^24[.]')) { throw 'Node version mismatch' }
    $env:RADAR_EXPECTED_SHA=$Revision
    $env:RADAR_SOURCE_SHA=$Revision
    $env:RADAR_CI_SCOPE='local'
    $env:RADAR_TRACEABILITY_EVIDENCE=Join-Path $run 'trace.json'
    $env:RADAR_CI_EVIDENCE=Join-Path $run 'coverage.json'
    $summary.stage='install'
    $env:npm_config_cache=Join-Path $PSScriptRoot 'npm-cache'
    npm ci --ignore-scripts --prefer-offline --no-audit --no-fund
    $summary.stage='contracts'
    node scripts/check-traceability.mjs
    npm run check
    npm run check:hygiene
    node scripts/check-inputs.mjs
    node scripts/check-template.mjs
    node scripts/check-doc-links.mjs
    npm run verify:kb-contract
    $summary.stage='coverage'
    npm run check:coverage
    $summary.stage='verify'
    $c=Get-Content $env:RADAR_CI_EVIDENCE -Raw | ConvertFrom-Json
    $t=Get-Content $env:RADAR_TRACEABILITY_EVIDENCE -Raw | ConvertFrom-Json
    if ($c.revision -cne $Revision -or $t.revision -cne $Revision -or $c.runtimeCoverage -cne 'PASS' -or
        $c.browser.status -cne 'PASS' -or $c.dirty -or $c.totals.line.percent -lt 80 -or
        (git rev-parse HEAD) -cne $Revision -or (git status --porcelain)) { throw 'Evidence check failed' }
    $summary.linePercent=$c.totals.line.percent
    $summary.result=if ($Diagnostic) {'DIAGNOSTIC_ONLY'} else {'LOCAL_PASS'}
  } finally { Pop-Location }
} finally {
  $env:PATH=$oldPath
  foreach ($name in $old.Keys) { [Environment]::SetEnvironmentVariable($name,$old[$name]) }
  $summary.finished=[datetime]::UtcNow
  $summary | ConvertTo-Json | Set-Content (Join-Path $run 'summary.json') -Encoding utf8NoBOM
  $summary | ConvertTo-Json
  if (Test-Path -LiteralPath $work) {
    $actual=(Resolve-Path -LiteralPath $work).Path
    if ($actual -ceq $work -and (Split-Path $actual -Leaf) -match '^radar-ci-[0-9a-f-]{36}$' -and
        !((Get-Item -LiteralPath $actual).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
      Remove-Item -LiteralPath $actual -Recurse -Force
    }
  }
}
