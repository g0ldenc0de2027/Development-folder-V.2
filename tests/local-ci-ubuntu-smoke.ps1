#Requires -Version 7.6
# Opt-in. Requires the approved Chrome profile, Docker Desktop and npm registry access.
param([Parameter(Mandatory)][string]$ChromeProfile,
      [Parameter(Mandatory)][ValidatePattern('\Asha256:[0-9a-f]{64}\z')][string]$Image)
Set-StrictMode -Version Latest
. (Join-Path $PSScriptRoot 'git-fixture-temp.ps1')
foreach($name in 'GIT_DIR','GIT_WORK_TREE','GIT_INDEX_FILE','GIT_COMMON_DIR'){
  if([Environment]::GetEnvironmentVariable($name)){throw "Unexpected Git environment $name"}
}
$ErrorActionPreference='Stop'
$d=Join-Path $env:TEMP ('df-480-тест ! '+[guid]::NewGuid().ToString('N'))
$fixture=$d
New-GitFixtureTempDirectory $fixture
$d=Join-Path $fixture 'repo'
Push-Location
try {
$PSNativeCommandUseErrorActionPreference=$true
$r="$d/2. INFO/Улучшения/Local-CI"
$null=New-Item -ItemType Directory "$r/tools","$d/scripts"
Copy-Item "$PSScriptRoot/../scripts/local-ci/ubuntu-inputs.mjs" $r
Copy-Item -LiteralPath $ChromeProfile -Destination "$r/tools"
(Get-Content "$PSScriptRoot/../scripts/local-ci/ubuntu-run.ps1" -Raw).Replace('radar-local:ubuntu24-node24',$Image)|Set-Content "$r/ubuntu-run.ps1" -Encoding utf8NoBOM
Set-Location -LiteralPath $d
git init -q
git config commit.gpgsign false
'2. INFO/','node_modules/'|Set-Content .gitignore
'24.22.1'|Set-Content .node-version
'{"name":"df-smoke","version":"1.0.0","description":"Проверка","dependencies":{"is-number":"7.0.0"},"scripts":{"check":"node scripts/assert.cjs","check:hygiene":"node scripts/assert.cjs","verify:kb-contract":"node scripts/assert.cjs","check:coverage":"node scripts/assert.cjs"}}'|Set-Content package.json
$integrity='sha512-41Cifkg6e8TylSpdtTpeLVMqvSBEVzTttHvERD741+pnZ8ANv0004MRL43QKPDlK9cGvNp6NZWZUBlbGXYxxng=='
@{lockfileVersion=3;packages=@{''=(Get-Content package.json -Raw|ConvertFrom-Json -AsHashtable);'node_modules/is-number'=@{version='7.0.0';integrity=$integrity;resolved='https://registry.npmjs.org/is-number/-/is-number-7.0.0.tgz'}}}|ConvertTo-Json -Depth 8|Set-Content package-lock.json
'check-traceability','check-inputs','check-template','check-doc-links'|ForEach-Object {''|Set-Content "scripts/$_.mjs"}
@'
const fs=require('fs'),assert=require('assert')
assert(require('is-number')(7))
assert.equal(process.getuid(),1000)
assert.equal(require('../package.json').description,'Проверка')
const status=fs.readFileSync('/proc/self/status','utf8')
assert.match(status,/NoNewPrivs:\s+1/)
assert.match(status,/CapEff:\s+0+\s/)
assert.equal(require('os').networkInterfaces().eth0,undefined)
assert.throws(()=>fs.writeFileSync('/opt/test',''),{code:'EROFS'})
fs.writeFileSync('/tmp/trace.json','{}')
fs.writeFileSync('/tmp/coverage.json',JSON.stringify({runtimeCoverage:'PASS',revision:process.env.RADAR_EXPECTED_SHA,totals:{line:{percent:100}}}))
'@|Set-Content scripts/assert.cjs
git add .
git -c user.name=Fixture -c user.email=fixture@example.invalid commit -qm fixture
$sha=git rev-parse HEAD
pwsh -NoProfile -File "$r/ubuntu-run.ps1" -Revision $sha
$summary=Get-Content "$r/runs/*/summary.json" -Raw | ConvertFrom-Json
if($summary.result -cne 'LOCAL_PASS' -or $summary.revision -cne $sha -or $summary.image -cne $Image){throw 'SMOKE_FAILED'}
} finally {
  $PSNativeCommandUseErrorActionPreference=$false
  Pop-Location
  Remove-GitFixtureTempDirectory $fixture
}
