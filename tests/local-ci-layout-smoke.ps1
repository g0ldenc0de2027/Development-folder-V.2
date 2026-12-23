#Requires -Version 7.6
# Synthetic argv and layout probe only. No Flutter SDK or application is involved.
param(
  [Parameter(Mandatory)][ValidatePattern('^sha256:[a-f0-9]{64}$')][string]$Image,
  [Parameter(Mandatory)][ValidatePattern('^sha256:[a-f0-9]{64}$')][string]$TarImage
)
Set-StrictMode -Version Latest
function Assert-That([bool]$Condition,[string]$Name) {
    if (-not $Condition) { throw "FAIL: $Name" }
}
if($env:DOCKER_HOST -or (docker context show) -cne 'desktop-linux'){throw 'Local desktop-linux required'}
Push-Location (Join-Path $PSScriptRoot '..')
try {
$ErrorActionPreference='Stop'
$src=Join-Path $env:TEMP ('df-484-Пример ! '+[guid]::NewGuid().ToString('N'))
$null=New-Item -ItemType Directory "$src/sdk/bin","$src/test/ui","$src/lib","$src/store"
try{
$script=@'
#!/bin/sh
set -eu
case "$*" in
 "--version") echo "Flutter 3.38.0";;
 "pub get --offline") test -f pubspec.yaml;;
 "analyze --no-pub") test -f lib/main.dart;;
 "test --no-pub") test -f test/a_test.dart && grep -q GOOD test/ui/b_test.dart;;
 *) exit 7;;
esac
'@
[IO.File]::WriteAllText("$src/sdk/bin/flutter",$script.Replace("`r","")+"`n")
docker --context desktop-linux run --rm --pull=never --read-only --network none --user 1000:1000 --cap-drop ALL --mount "type=bind,source=$src,target=/fixture" $TarImage tar --mode=755 -C /fixture -czf /fixture/sdk.tar.gz sdk
if($LASTEXITCODE){throw 'archive'}
'fn main'|Set-Content "$src/lib/main.dart"
'name: demo'|Set-Content "$src/pubspec.yaml"
'first'|Set-Content "$src/test/a_test.dart"
foreach($value in 'GOOD','BAD','GOOD'){
$value|Set-Content "$src/test/ui/b_test.dart"
node --input-type=module -e "import {plan,digest} from './scripts/local-ci/offline.mjs';import fs from 'node:fs';const dir=process.argv[1];fs.writeFileSync(dir+'/m.json',JSON.stringify({schema:1,profiles:['flutter-app'],os:'ubuntu',mode:'bootstrap',image:process.argv[2],versions:{flutter:'3.38.0'},steps:plan('flutter-app','bootstrap'),files:Object.fromEntries(['sdk.tar.gz','lib/main.dart','test/a_test.dart','test/ui/b_test.dart','pubspec.yaml'].map(k=>[k,digest(dir+'/'+k)]))}))" $src $Image
if($LASTEXITCODE){throw 'manifest'}
$pin=(Get-FileHash "$src/m.json").Hash.ToLowerInvariant()
$prepared=node scripts/local-ci/offline.mjs prepare "$src/store" "$src/m.json" $pin $src
Assert-That ($LASTEXITCODE -eq 0) 'Prepare completed'
$receipt=$prepared|ConvertFrom-Json
Assert-That ($receipt.approval -ceq $pin -and $receipt.status -ceq 'PREPARED') 'Prepared the reviewed manifest'
$prepared
$PSNativeCommandUseErrorActionPreference=$false
$out=node scripts/local-ci/offline.mjs run "$src/store" "$src/m.json" $pin
$code=$LASTEXITCODE
$out
$r=$out|ConvertFrom-Json
Assert-That ($r.approval -ceq $pin -and $r.testScope -ceq 'suite') 'Ran the reviewed suite'
if ($value -eq 'GOOD') {
    Assert-That ($code -eq 0 -and $r.status -ceq 'PASS') 'Both test files passed'
} else {
    Assert-That ($code -eq 1 -and $r.status -ceq 'FAIL' -and $r.failedStep -eq 3) 'Nested test failed at step three'
}
}
}finally{if((Split-Path $src -Parent) -eq $env:TEMP -and (Split-Path $src -Leaf) -match '^df-484-Пример ! [a-f0-9]{32}$' -and !(Get-Item -LiteralPath $src).LinkType){Remove-Item -LiteralPath $src -Recurse -Force}}
} finally { Pop-Location }
