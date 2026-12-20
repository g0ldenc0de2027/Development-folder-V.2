#requires -Version 7.4
param([Parameter(Mandatory)][ValidatePattern('^[0-9a-f]{40}$')][string]$Revision)
$ErrorActionPreference='Stop'
$PSNativeCommandUseErrorActionPreference=$true
$root=(Resolve-Path (Join-Path $PSScriptRoot '../../..')).Path
if((git -C $root rev-parse HEAD) -cne $Revision){throw 'STALE_HEAD'}
$tag='radar-local:ubuntu24-node24'
function Invoke-LocalDocker { & docker --context desktop-linux @args }
$image=Invoke-LocalDocker image inspect $tag --format '{{.Id}}'
$id=[guid]::NewGuid().ToString('N')
$runId=$Revision.Substring(0,12)+'-'+$id.Substring(0,8)
$run=Join-Path $PSScriptRoot "runs/$runId"
$null=New-Item -ItemType Directory -Path $run
Write-Output "LOCAL_RUN_ID=$runId"
$summary=[ordered]@{revision=$Revision;platform='Unix';result='FAIL';stage='setup';started=[datetime]::UtcNow;image=$image}
$cache="radar-deps-$id"
$work=Join-Path ([IO.Path]::GetTempPath()) "radar-linux-$id"
$null=New-Item -ItemType Directory -Path $work
$deps=$null
$worker=$null
$volume=$null
try {
  $uri=[uri]::new($root+[IO.Path]::DirectorySeparatorChar)
  git clone --quiet --bare --depth 1 --single-branch -- $uri.AbsoluteUri "$work/revision.git"
  if ((git --git-dir="$work/revision.git" rev-parse HEAD) -cne $Revision){throw 'WRONG_REVISION'}
  git --git-dir="$work/revision.git" config --remove-section remote.origin
  foreach ($file in 'package-lock.json','package.json') {
    git -C $root show "${Revision}:$file" > "$work/$file"
  }
  $lock=Get-Content "$work/package-lock.json" -Raw | ConvertFrom-Json -AsHashtable
  foreach($pkg in $lock.packages.Values){
    if($pkg.resolved -and ($pkg.resolved -cnotmatch '^https://registry\.npmjs\.org/' -or !$pkg.integrity)){throw 'UNEXPECTED_DEPENDENCY'}
  }
  $summary.stage='dependencies'
  $volume=Invoke-LocalDocker volume create $cache
  $deps=Invoke-LocalDocker create --mount "type=volume,src=$cache,dst=/home/ubuntu" --memory 3g --cpus 3 $image npm ci --ignore-scripts --no-audit --no-fund --fetch-retries=1
  foreach ($file in 'package-lock.json','package.json') {
    Invoke-LocalDocker cp "$work/$file" "${deps}:/home/ubuntu/$file"
  }
  Invoke-LocalDocker start -a $deps
  if((Invoke-LocalDocker inspect $deps --format '{{.State.ExitCode}}') -ne '0'){throw 'INSTALL_FAILED'}
  $profileFile=Join-Path $PSScriptRoot 'tools/chrome.json'
  if((Get-FileHash $profileFile).Hash -ne 'FF84D8BE3EA624491ED9215DFFCE7847C9AE1EFCCA61C67BAD459EBE04942C2A'){throw 'SECCOMP_PROFILE_CHANGED'}
  $worker=Invoke-LocalDocker create --network none --security-opt "seccomp=$profileFile" --mount "type=volume,src=$cache,dst=/deps,readonly" --cpus 4 --memory 6g --shm-size 1g --pids-limit 768 $image sleep 1200
  Invoke-LocalDocker start $worker
  if((Invoke-LocalDocker inspect $worker --format '{{.HostConfig.NetworkMode}}') -cne 'none'){throw 'NETWORK_REQUIRED_OFF'}
  Invoke-LocalDocker cp "$work/revision.git" "${worker}:/tmp/revision.git"
  $summary.stage='checkout'
  Invoke-LocalDocker exec $worker bash -ec 'mkdir repo && cd repo && cp -R /tmp/revision.git .git && git --git-dir=.git config core.bare false && git checkout -q --detach "$1" && cp -R /deps/node_modules .' bash $Revision
  $summary.node=Invoke-LocalDocker exec $worker node -p process.versions.node
  $summary.expectedNode=(git -C $root show "${Revision}:.node-version").Trim()
  if($summary.node -cne $summary.expectedNode){throw 'WRONG_NODE'}
  $summary.npm=Invoke-LocalDocker exec $worker npm --version
  $summary.stage='contracts'
  $opts=@('exec','-w','/home/ubuntu/repo','-e',"RADAR_EXPECTED_SHA=$Revision",'-e',"RADAR_SOURCE_SHA=$Revision",'-e','RADAR_CI_SCOPE=local','-e','RADAR_TRACEABILITY_EVIDENCE=/tmp/trace.json','-e','RADAR_CI_EVIDENCE=/tmp/coverage.json',$worker)
  Invoke-LocalDocker @opts bash -ec 'node scripts/check-traceability.mjs && npm run check && npm run check:hygiene && node scripts/check-inputs.mjs && node scripts/check-template.mjs && node scripts/check-doc-links.mjs && npm run verify:kb-contract'
  Invoke-LocalDocker cp "${worker}:/tmp/trace.json" "$run/trace.json"
  $summary.stage='coverage'
  try { Invoke-LocalDocker @opts npm run check:coverage }
  finally { Invoke-LocalDocker cp "${worker}:/tmp/coverage.json" "$run/coverage.json" }
  $summary.stage='verify'
  Invoke-LocalDocker @opts bash -ec 'test -z "$(git status --porcelain)" && test "$(git rev-parse HEAD)" = "$RADAR_EXPECTED_SHA"'
  $c=Get-Content "$run/coverage.json" -Raw|ConvertFrom-Json
  if($c.runtimeCoverage -ne 'PASS' -or $c.revision -cne $Revision){throw 'INVALID_COVERAGE'}
  $summary.linePercent=$c.totals.line.percent
  $summary.result='LOCAL_PASS'
}finally{
  $summary.finished=[datetime]::UtcNow
  $summary|ConvertTo-Json|Set-Content "$run/summary.json" -Encoding utf8NoBOM
  $summary|ConvertTo-Json
  foreach($container in $worker,$deps){if($container -match '^[a-f0-9]{64}$'){Invoke-LocalDocker rm -f $container}}
  if($volume -ceq $cache){Invoke-LocalDocker volume rm $volume}
  if((Resolve-Path -LiteralPath $work).Path -ceq $work -and (Split-Path $work -Leaf) -ceq "radar-linux-$id" -and !((Get-Item -LiteralPath $work).Attributes -band [IO.FileAttributes]::ReparsePoint)){Remove-Item -LiteralPath $work -Recurse -Force}
}
