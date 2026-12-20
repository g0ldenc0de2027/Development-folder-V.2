#requires -Version 7.4
param([Parameter(Mandatory)][ValidatePattern('^[a-f0-9]{40}$')][string]$Revision)
$ErrorActionPreference='Stop'
$PSNativeCommandUseErrorActionPreference=$true
$root=(Resolve-Path (Join-Path $PSScriptRoot '../../..')).Path
if((git -C $root rev-parse HEAD) -cne $Revision){throw 'STALE_HEAD'}
$work=Join-Path $env:TEMP ('radar-build-'+[guid]::NewGuid())
$out=Join-Path $PSScriptRoot ('builds/'+$Revision+'/'+[datetime]::UtcNow.ToString('yyyyMMddHHmmss'))
$null=New-Item -ItemType Directory -Path (Split-Path $out) -Force
try{
 $zip=Join-Path $PSScriptRoot 'tools/node-v24.22.1-win-x64.zip'
 if((Get-FileHash $zip).Hash -ne 'D2046D28C2C3DCD211AC5145C0BF30E2047EF9DFB306693C8C6E2ECCD8B95FA5'){throw 'NODE_DIGEST'}
 Expand-Archive $zip $work
 $env:PATH="$work\node-v24.22.1-win-x64;"+$env:PATH
 $env:npm_config_cache=Join-Path $PSScriptRoot 'npm-cache'
 git clone --quiet --no-hardlinks --single-branch --no-checkout -- $root "$work/repo"
 Push-Location "$work/repo"
 try{
   git remote remove origin
   git checkout --quiet --detach $Revision
   npm ci --ignore-scripts --prefer-offline --no-fund --no-audit
   node node_modules/electron/install.js
   node scripts/build-desktop.mjs --out "$work/candidate" --expected-sha $Revision
   Copy-Item -LiteralPath "$work/candidate" -Destination $out -Recurse
   Get-ChildItem -LiteralPath $out -File -Recurse|ForEach-Object {
     [ordered]@{file=[IO.Path]::GetRelativePath($out,$_.FullName);sha256=(Get-FileHash -LiteralPath $_.FullName).Hash;bytes=$_.Length}
   }|ConvertTo-Json -AsArray|Set-Content "$out.sha256.json" -Encoding utf8NoBOM
   Write-Output $out
 }finally{Pop-Location}
}finally{
 if((Test-Path -LiteralPath $work) -and (Resolve-Path -LiteralPath $work).Path -ceq $work -and (Split-Path $work -Leaf) -match '^radar-build-[a-f0-9-]{36}$' -and !((Get-Item -LiteralPath $work).Attributes -band [IO.FileAttributes]::ReparsePoint)){Remove-Item -LiteralPath $work -Force -Recurse}
}
