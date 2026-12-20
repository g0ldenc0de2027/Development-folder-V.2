$ErrorActionPreference='Stop'
$PSNativeCommandUseErrorActionPreference=$true
$env:Path='C:\In\node;C:\In\git\cmd;C:\In\pwsh;'+$env:Path
$rev=(Get-Content C:\In\revision.txt -Raw).Trim()
$s=[ordered]@{revision=$rev;started=[datetime]::UtcNow;stage='checkout';platform='Win32NT';result='FAIL';isolation='WindowsSandbox'}
try {
  'started'|Set-Content C:\Out\state.txt
  Copy-Item C:\In\repo C:\repo -Recurse -Force
  Set-Location C:\repo
  $s.node=node -p process.versions.node
  $s.expectedNode=(Get-Content .node-version -Raw).Trim()
  if($s.node -ne $s.expectedNode -or (git rev-parse HEAD) -cne $rev -or (git status --porcelain)){throw 'CHECKOUT'}
  $env:RADAR_EXPECTED_SHA=$env:RADAR_SOURCE_SHA=$rev
  $env:RADAR_CI_SCOPE='local'
  $env:RADAR_CI_EVIDENCE='C:\Out\coverage.json'
  $env:RADAR_TRACEABILITY_EVIDENCE='C:\Out\trace.json'
  $s.stage='contracts'
  node scripts/check-traceability.mjs
  npm run check
  npm run check:hygiene
  node scripts/check-inputs.mjs
  node scripts/check-template.mjs
  node scripts/check-doc-links.mjs
  npm run verify:kb-contract
  $s.stage='coverage'
  npm run check:coverage |Tee-Object -FilePath C:\Out\tests.log
  $s.stage='verify'
  $c=Get-Content $env:RADAR_CI_EVIDENCE -Raw|ConvertFrom-Json
  if($c.runtimeCoverage -ne 'PASS' -or (git status --porcelain)){throw 'FAILED'}
  $s.linePercent=$c.totals.line.percent
  $s.result='LOCAL_PASS'
} catch {
  $_.Exception.Message|Set-Content C:\Out\failure.txt
  throw
} finally {
  $s.finished=[datetime]::UtcNow
  $s|ConvertTo-Json|Set-Content C:\Out\summary.json -Encoding utf8NoBOM
}
