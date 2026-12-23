#requires -Version 7.4
param([Parameter(Mandatory)][ValidatePattern('^[a-f0-9]{40}$')][string]$Revision)
$ErrorActionPreference='Stop'
$PSNativeCommandUseErrorActionPreference=$true
$top=@(git -C $PSScriptRoot rev-parse --show-toplevel 2>$null)
if($LASTEXITCODE -ne 0 -or $top.Count -eq 0){throw 'SANDBOX_ROOT_NOT_GIT'}
$root=[IO.Path]::GetFullPath(([string]$top[0]).Trim())
$rootNorm=$root.Replace('\','/').TrimEnd('/')
$scriptNorm=([IO.Path]::GetFullPath($PSScriptRoot)).Replace('\','/').TrimEnd('/')
$allowedScriptDirs=@("$rootNorm/scripts/local-ci","$rootNorm/2. INFO/Улучшения/Local-CI")
if(-not ($allowedScriptDirs | Where-Object { $scriptNorm -ieq $_ })){throw 'SANDBOX_ROOT_MISMATCH'}
if((git -C $root rev-parse HEAD) -cne $Revision){throw 'STALE_HEAD'}
$zip=Join-Path $PSScriptRoot 'tools/node-v24.22.1-win-x64.zip'
if(-not (Test-Path -LiteralPath $zip -PathType Leaf)){throw 'NODE_ZIP_MISSING'}
if((Get-FileHash $zip).Hash -ne 'D2046D28C2C3DCD211AC5145C0BF30E2047EF9DFB306693C8C6E2ECCD8B95FA5'){throw 'NODE_DIGEST'}
$id=[guid]::NewGuid().ToString('N')
$work=Join-Path $env:TEMP "radar-wsb-$id"
$src=Join-Path $work 'input'
$out=Join-Path $PSScriptRoot ('runs/'+$Revision.Substring(0,12)+'-'+$id.Substring(0,8))
$started=$false
try{
 $null=New-Item -ItemType Directory -Path $src,$out
 Write-Output "Sandbox $work"
 Write-Output "Output $out"
 Expand-Archive $zip $src
 Rename-Item -LiteralPath "$src/node-v24.22.1-win-x64" -NewName node
 Copy-Item "$PSScriptRoot/guest.ps1" $src
 $Revision|Set-Content "$src/revision.txt" -Encoding ascii
 $uri=[uri]::new($root+[IO.Path]::DirectorySeparatorChar)
 # Support non-default/feature branch revisions by cloning local objects without --single-branch restriction (KMI-004).
 git clone --quiet --no-checkout --local -- $uri.AbsoluteUri "$src/repo"
 Push-Location "$src/repo"
 try{
  git remote remove origin
  git checkout --quiet --detach $Revision
  if((git rev-parse HEAD) -cne $Revision){throw 'REVISION'}
  $env:PATH="$src\node;"+$env:PATH
  $env:npm_config_cache=Join-Path $PSScriptRoot 'npm-cache'
  npm ci --ignore-scripts --no-fund --no-audit --prefer-offline
 }finally{Pop-Location}
 foreach($item in @(@('C:\Program Files\Git',"$src/git"),@('C:\Program Files\PowerShell\7',"$src/pwsh"))){
  $PSNativeCommandUseErrorActionPreference=$false
  robocopy $item[0] $item[1] /E /XJ /R:1 /W:1 /XF gitconfig *.pem *.key /XD tmp |Out-Null
  if($LASTEXITCODE -ge 8){throw 'TOOLS_COPY'}
  $PSNativeCommandUseErrorActionPreference=$true
 }
 $inputPath=[Security.SecurityElement]::Escape($src)
 $outputPath=[Security.SecurityElement]::Escape($out)
 @"
<Configuration>
<Networking>Disable</Networking><vGPU>Disable</vGPU><ClipboardRedirection>Disable</ClipboardRedirection>
<AudioInput>Disable</AudioInput><VideoInput>Disable</VideoInput><PrinterRedirection>Disable</PrinterRedirection>
<MemoryInMB>8192</MemoryInMB>
<MappedFolders>
<MappedFolder><HostFolder>$inputPath</HostFolder><SandboxFolder>C:\In</SandboxFolder><ReadOnly>true</ReadOnly></MappedFolder>
<MappedFolder><HostFolder>$outputPath</HostFolder><SandboxFolder>C:\Out</SandboxFolder><ReadOnly>false</ReadOnly></MappedFolder>
</MappedFolders>
<LogonCommand><Command>cmd.exe /c C:\In\pwsh\pwsh.exe -NoProfile -File C:\In\guest.ps1 &gt; C:\Out\guest.log 2&gt;&amp;1</Command></LogonCommand>
</Configuration>
"@|Set-Content "$work/pilot.wsb" -Encoding utf8NoBOM
 Start-Process WindowsSandbox.exe -ArgumentList ('"'+$work+'\pilot.wsb"') -WindowStyle Hidden
 $started=$true
 exit 0
}finally{
 if(-not $started -and (Test-Path -LiteralPath $work)){
  Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
 }
}
