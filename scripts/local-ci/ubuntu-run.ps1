#requires -Version 7.4
param([Parameter(Mandatory)][ValidatePattern('^[0-9a-f]{40}$')][string]$Revision)
Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'
$PSNativeCommandUseErrorActionPreference=$true
$root=(Resolve-Path (Join-Path $PSScriptRoot '../../..')).Path
if((git -C $root rev-parse HEAD) -cne $Revision){throw 'STALE_HEAD'}
$tag='radar-local:ubuntu24-node24'
function Invoke-LocalDocker { & docker --context desktop-linux @args }
function Export-WorkerReport([string]$Name) {
  # Docker cp cannot reliably access tmpfs. Stream only bounded regular files.
  $read='const fs=require("node:fs"),fd=fs.openSync(process.argv[1],fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK),s=fs.fstatSync(fd);if(!s.isFile()||!s.size||s.size>16777216)process.exit(1);const b=Buffer.alloc(s.size);if(fs.readSync(fd,b)!==s.size)process.exit(1);process.stdout.write(b)'
  docker --context desktop-linux exec $worker node -e $read "/tmp/$Name" > "$run/$Name"
  if($LASTEXITCODE -ne 0){throw 'INVALID_WORKER_REPORT'}
}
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
  node "$PSScriptRoot/ubuntu-inputs.mjs" $work $Revision
  if($LASTEXITCODE -ne 0){throw 'INVALID_NPM_INPUTS'}
  $isolation=@('--read-only','--user','1000:1000','--cap-drop','ALL','--security-opt','no-new-privileges',
    '--tmpfs','/tmp:rw,nosuid,nodev,mode=1777,size=1g')
  $summary.stage='dependencies'
  $volume=Invoke-LocalDocker volume create $cache
  $deps=Invoke-LocalDocker create @isolation --pull never --pids-limit 256 --mount "type=volume,src=$cache,dst=/home/ubuntu" --memory 3g --cpus 3 $image npm ci --ignore-scripts --no-audit --no-fund --fetch-retries=1
  foreach ($file in 'package-lock.json','package.json') {
    Invoke-LocalDocker cp "$work/$file" "${deps}:/home/ubuntu/$file"
  }
  Invoke-LocalDocker start -a $deps
  if((Invoke-LocalDocker inspect $deps --format '{{.State.ExitCode}}') -ne '0'){throw 'INSTALL_FAILED'}
  $profileFile=Join-Path $PSScriptRoot 'tools/chrome.json'
  if((Get-FileHash $profileFile).Hash -ne 'FF84D8BE3EA624491ED9215DFFCE7847C9AE1EFCCA61C67BAD459EBE04942C2A'){throw 'SECCOMP_PROFILE_CHANGED'}
  $worker=Invoke-LocalDocker create @isolation --pull never --tmpfs '/home/ubuntu:rw,nosuid,nodev,uid=1000,gid=1000,mode=0700,size=3g' --network none --security-opt "seccomp=$profileFile" --mount "type=volume,src=$cache,dst=/deps,readonly" --cpus 4 --memory 6g --shm-size 1g --pids-limit 768 $image sleep 1200
  Invoke-LocalDocker start $worker
  if((Invoke-LocalDocker inspect $worker --format '{{.HostConfig.NetworkMode}}') -cne 'none'){throw 'NETWORK_REQUIRED_OFF'}
  # Native-to-native pipe preserves tar bytes under PowerShell 7.4+.
  tar --format ustar -cf - -C $work revision.git | docker --context desktop-linux exec -i $worker tar -xf - -C /tmp --no-same-owner
  if($LASTEXITCODE -ne 0){throw 'REVISION_TRANSFER_FAILED'}
  $summary.stage='checkout'
  Invoke-LocalDocker exec $worker bash -ec 'mkdir repo && cd repo && mv /tmp/revision.git .git && git --git-dir=.git config core.bare false && git checkout -q --detach "$1" && cp -R /deps/node_modules .' bash $Revision
  $summary.node=Invoke-LocalDocker exec $worker node -p process.versions.node
  $summary.expectedNode=(git -C $root show "${Revision}:.node-version").Trim()
  if($summary.node -cne $summary.expectedNode){throw 'WRONG_NODE'}
  $summary.npm=Invoke-LocalDocker exec $worker npm --version
  $summary.stage='contracts'
  $opts=@('exec','-w','/home/ubuntu/repo','-e',"RADAR_EXPECTED_SHA=$Revision",'-e',"RADAR_SOURCE_SHA=$Revision",'-e','RADAR_CI_SCOPE=local','-e','RADAR_TRACEABILITY_EVIDENCE=/tmp/trace.json','-e','RADAR_CI_EVIDENCE=/tmp/coverage.json',$worker)
  Invoke-LocalDocker @opts bash -ec 'node scripts/check-traceability.mjs && npm run check && npm run check:hygiene && node scripts/check-inputs.mjs && node scripts/check-template.mjs && node scripts/check-doc-links.mjs && npm run verify:kb-contract'
  Export-WorkerReport 'trace.json'
  $summary.stage='coverage'
  try { Invoke-LocalDocker @opts npm run check:coverage }
  finally { Export-WorkerReport 'coverage.json' }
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
