#Requires -Version 7.6
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$GitleaksPath,
    [string]$GitleaksArchivePath,
    [string]$TempRoot = [System.IO.Path]::GetTempPath()
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$repoRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$scanner = Join-Path $repoRoot 'scripts/scan-git-objects.ps1'
$maintenance = Join-Path $repoRoot 'scripts/invoke-git-maintenance.ps1'
$gitExecutable = (Get-Command git -ErrorAction Stop).Source
$pwshExecutable = (Get-Command pwsh -ErrorAction Stop).Source
$scratch = Join-Path ([IO.Path]::GetFullPath($TempRoot)) ('dfv2-git-objects-' + [guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($scratch)
$scratchOwnershipMarker = Join-Path $scratch '.dfv2-t162-owned'
$scratchOwnershipValue = [guid]::NewGuid().ToString('N')
[IO.File]::WriteAllText($scratchOwnershipMarker,$scratchOwnershipValue,[Text.UTF8Encoding]::new($false))
$passed = 0

function Invoke-Git {
    param([Parameter(Mandatory)][string]$Root,[Parameter(Mandatory)][string[]]$Arguments,[switch]$AllowFailure)
    $output = @(& $gitExecutable -C $Root @Arguments 2>$null)
    $code = $LASTEXITCODE
    if (-not $AllowFailure -and $code -ne 0) { throw ('Fixture Git command failed: ' + ($Arguments -join ' ')) }
    return [pscustomobject]@{ExitCode=$code;Output=@($output | ForEach-Object { [string]$_ })}
}

function New-TestRepository {
    $root = Join-Path $scratch ('repo-' + [guid]::NewGuid().ToString('N'))
    [void][IO.Directory]::CreateDirectory($root)
    $null = Invoke-Git $Root @('init','-q','-b','main')
    $null = Invoke-Git $Root @('config','user.name','Fixture')
    $null = Invoke-Git $Root @('config','user.email','fixture@example.invalid')
    [IO.File]::WriteAllText((Join-Path $root 'README.md'),"synthetic fixture`n",[Text.UTF8Encoding]::new($false))
    $null = Invoke-Git $Root @('add','README.md')
    $null = Invoke-Git $Root @('commit','-q','-m','initial')
    $policyDirectory = Join-Path $root 'config/github'
    [void][IO.Directory]::CreateDirectory($policyDirectory)
    [IO.File]::WriteAllText((Join-Path $policyDirectory 'repository.json'),'{"commitIdentity":{"login":"Fixture","userId":"1"}}',[Text.UTF8Encoding]::new($false))
    return $root
}

function Write-BlobBytes {
    param(
        [Parameter(Mandatory)][string]$Root,
        [Parameter(Mandatory)][byte[]]$Bytes,
        [string]$ObjectDirectory
    )
    $start = [Diagnostics.ProcessStartInfo]::new()
    $start.FileName = $gitExecutable
    $start.UseShellExecute = $false
    $start.RedirectStandardInput = $true
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    if ($ObjectDirectory) { $start.Environment['GIT_OBJECT_DIRECTORY'] = $ObjectDirectory }
    foreach ($argument in @('-C',$Root,'hash-object','-w','--stdin')) { $start.ArgumentList.Add($argument) }
    $process = [Diagnostics.Process]::new()
    $process.StartInfo = $start
    $null = $process.Start()
    $process.StandardInput.BaseStream.Write($Bytes,0,$Bytes.Length)
    $process.StandardInput.Close()
    $stdout = $process.StandardOutput.ReadToEnd()
    $stderr = $process.StandardError.ReadToEnd()
    $process.WaitForExit()
    if ($process.ExitCode -ne 0) { throw ('Could not write fixture blob: ' + $stderr) }
    $process.Dispose()
    return $stdout.Trim()
}

function Write-Blob {
    param([Parameter(Mandatory)][string]$Root,[Parameter(Mandatory)][string]$Value,[string]$ObjectDirectory)
    return Write-BlobBytes -Root $Root -Bytes ([Text.Encoding]::UTF8.GetBytes($Value)) -ObjectDirectory $ObjectDirectory
}

function New-LooseBlobSet {
    param([Parameter(Mandatory)][string]$Root,[Parameter(Mandatory)][int]$Count,[string]$ObjectDirectory)
    $objectsRoot = if ($ObjectDirectory) { $ObjectDirectory } else { Join-Path $Root '.git/objects' }
    for ($index = 0; $index -lt $Count; $index++) {
        $content = [Text.Encoding]::ASCII.GetBytes('synthetic loose object ' + $index)
        $header = [Text.Encoding]::ASCII.GetBytes('blob ' + $content.Length + [char]0)
        $raw = [byte[]]::new($header.Length + $content.Length)
        [Buffer]::BlockCopy($header,0,$raw,0,$header.Length)
        [Buffer]::BlockCopy($content,0,$raw,$header.Length,$content.Length)
        $oid = [Convert]::ToHexString([Security.Cryptography.SHA1]::HashData($raw)).ToLowerInvariant()
        $objectDirectory = Join-Path $objectsRoot $oid.Substring(0,2)
        [void][IO.Directory]::CreateDirectory($objectDirectory)
        $objectPath = Join-Path $objectDirectory $oid.Substring(2)
        $output = [IO.File]::Open($objectPath,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
        $deflater = [IO.Compression.ZLibStream]::new($output,[IO.Compression.CompressionLevel]::Fastest,$true)
        try {
            $deflater.Write($raw,0,$raw.Length)
        } finally {
            $deflater.Dispose()
            $output.Dispose()
        }
    }
}

function New-AutoGcTriggerBlobSet {
    param([Parameter(Mandatory)][string]$Root,[int]$Count = 3,[string]$ObjectDirectory)
    $objectsRoot = if ($ObjectDirectory) { $ObjectDirectory } else { Join-Path $Root '.git/objects' }
    $bucketDirectory = Join-Path $objectsRoot '17'
    [void][IO.Directory]::CreateDirectory($bucketDirectory)
    $created = 0
    $nonce = 0
    while ($created -lt $Count) {
        $content = [Text.Encoding]::ASCII.GetBytes('synthetic auto-gc trigger ' + $nonce)
        $header = [Text.Encoding]::ASCII.GetBytes('blob ' + $content.Length + [char]0)
        $raw = [byte[]]::new($header.Length + $content.Length)
        [Buffer]::BlockCopy($header,0,$raw,0,$header.Length)
        [Buffer]::BlockCopy($content,0,$raw,$header.Length,$content.Length)
        $hash = [Security.Cryptography.SHA1]::HashData($raw)
        if ($hash[0] -eq 0x17) {
            $oid = [Convert]::ToHexString($hash).ToLowerInvariant()
            $objectPath = Join-Path $bucketDirectory $oid.Substring(2)
            if (-not [IO.File]::Exists($objectPath)) {
                $output = [IO.File]::Open($objectPath,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
                $deflater = [IO.Compression.ZLibStream]::new($output,[IO.Compression.CompressionLevel]::Fastest,$true)
                try {
                    $deflater.Write($raw,0,$raw.Length)
                } finally {
                    $deflater.Dispose()
                    $output.Dispose()
                }
                $created++
            }
        }
        $nonce++
    }
}

function New-SyntheticSecretBody([string]$Label) {
    $bytes = [Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes('dfv2-t162:' + $Label))
    return (-join ($bytes | ForEach-Object { $_.ToString('x2') })).Substring(0,36)
}

function Run-PowerShellFile {
    param([Parameter(Mandatory)][string]$FilePath,[string[]]$Arguments,[string]$WorkingDirectory,[System.Collections.IDictionary]$Environment=@{})
    $start = [Diagnostics.ProcessStartInfo]::new()
    $start.FileName = $pwshExecutable
    $start.UseShellExecute = $false
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    $start.StandardOutputEncoding = [Text.UTF8Encoding]::new($false)
    $start.StandardErrorEncoding = [Text.UTF8Encoding]::new($false)
    $start.WorkingDirectory = $WorkingDirectory
    foreach ($argument in @('-NoLogo','-NoProfile','-File',$FilePath) + @($Arguments)) { $start.ArgumentList.Add([string]$argument) }
    foreach ($name in $Environment.Keys) { $start.Environment[[string]$name] = [string]$Environment[$name] }
    $process = [Diagnostics.Process]::new()
    $process.StartInfo = $start
    $null = $process.Start()
    $stdoutTask = $process.StandardOutput.ReadToEndAsync()
    $stderrTask = $process.StandardError.ReadToEndAsync()
    if (-not $process.WaitForExit(600000)) { $process.Kill($true); $process.WaitForExit(); throw 'PowerShell fixture timed out' }
    $result = [pscustomobject]@{
        ExitCode = $process.ExitCode
        StdOut = $stdoutTask.GetAwaiter().GetResult()
        StdErr = $stderrTask.GetAwaiter().GetResult()
    }
    $process.Dispose()
    return $result
}

function Run-Scanner {
    param(
        [Parameter(Mandatory)][string]$Root,
        [switch]$Quiet,
        [string]$AttestationPath,
        [string]$GitleaksExecutable = $GitleaksPath,
        [string]$Scanner = $scanner,
        [int]$GitTimeoutSeconds,
        [System.Collections.IDictionary]$Environment = @{}
    )
    $arguments = @('-RepositoryRoot',$Root,'-GitPath',$gitExecutable,'-GitleaksPath',$GitleaksExecutable,'-TemporaryRoot',$scratch)
    $childEnvironment = @{}
    foreach ($name in $Environment.Keys) { $childEnvironment[[string]$name] = $Environment[$name] }
    if ([string]::Equals($GitleaksExecutable, $GitleaksPath, [StringComparison]::OrdinalIgnoreCase)) {
        if (-not [string]::IsNullOrWhiteSpace($GitleaksArchivePath)) { $arguments += @('-GitleaksArchivePath',$GitleaksArchivePath) }
    } elseif (-not $childEnvironment.ContainsKey('GITLEAKS_ARCHIVE_PATH')) {
        $childEnvironment['GITLEAKS_ARCHIVE_PATH'] = ''
    }
    if ($GitTimeoutSeconds -gt 0) { $arguments += @('-GitTimeoutSeconds',[string]$GitTimeoutSeconds) }
    if ($Quiet) { $arguments += '-Quiet' }
    if ($AttestationPath) { $arguments += @('-AttestationPath',$AttestationPath) }
    return Run-PowerShellFile -FilePath $Scanner -Arguments $arguments -WorkingDirectory $Root -Environment $childEnvironment
}

function Run-Maintenance {
    param(
        [Parameter(Mandatory)][string]$Root,
        [Parameter(Mandatory)][string]$Operation,
        [System.Collections.IDictionary]$Environment = @{}
    )
    $arguments = @('-Operation',$Operation,'-RepositoryRoot',$Root,'-GitPath',$gitExecutable,'-GitleaksPath',$GitleaksPath,'-TemporaryRoot',$scratch)
    if (-not [string]::IsNullOrWhiteSpace($GitleaksArchivePath)) { $arguments += @('-GitleaksArchivePath',$GitleaksArchivePath) }
    return Run-PowerShellFile -FilePath $maintenance -Arguments $arguments -WorkingDirectory $Root -Environment $Environment
}

function Assert-Exit {
    param([Parameter(Mandatory)]$Result,[Parameter(Mandatory)][int]$Expected,[string]$Message)
    if ($Result.ExitCode -ne $Expected) {
        throw ($Message + " exit=" + $Result.ExitCode + " stdout=" + $Result.StdOut + " stderr=" + $Result.StdErr)
    }
}

function Assert-Contains {
    param([Parameter(Mandatory)][string]$Text,[Parameter(Mandatory)][string]$Needle,[string]$Message)
    if (-not $Text.Contains($Needle,[StringComparison]::Ordinal)) { throw ($Message + ': missing ' + $Needle + ' text=' + $Text) }
}

function Pass-Case([string]$Name) {
    $script:passed++
    Write-Output ('PASS: ' + $Name)
}

function Rewrite-LooseObjectPayload {
    param([Parameter(Mandatory)][string]$Root,[Parameter(Mandatory)][string]$Oid)
    $objectPath = Join-Path $Root ('.git/objects/' + $Oid.Substring(0,2) + '/' + $Oid.Substring(2))
    [IO.File]::SetAttributes($objectPath,[IO.FileAttributes]::Normal)
    $compressed = [IO.File]::ReadAllBytes($objectPath)
    $input = [IO.MemoryStream]::new($compressed,$false)
    $inflater = [IO.Compression.ZLibStream]::new($input,[IO.Compression.CompressionMode]::Decompress)
    $payloadStream = [IO.MemoryStream]::new()
    try {
        $inflater.CopyTo($payloadStream)
        $payload = [Text.Encoding]::UTF8.GetString($payloadStream.ToArray())
        if (-not $payload.Contains('harmless',[StringComparison]::Ordinal)) { throw 'Fixture payload was not replaceable' }
        $payload = $payload.Replace('harmless','HAAAAAAA')
        $output = [IO.MemoryStream]::new()
        $deflater = [IO.Compression.ZLibStream]::new($output,[IO.Compression.CompressionLevel]::Optimal,$true)
        $bytes = [Text.Encoding]::UTF8.GetBytes($payload)
        try {
            $deflater.Write($bytes,0,$bytes.Length)
        } finally { $deflater.Dispose() }
        [IO.File]::WriteAllBytes($objectPath,$output.ToArray())
        $output.Dispose()
    } finally {
        $payloadStream.Dispose()
        $inflater.Dispose()
        $input.Dispose()
    }
}

function New-FakeGitleaksScanner {
    param([Parameter(Mandatory)][ValidateSet('missing','empty','null','exit1-empty','exit0-findings')][string]$Mode)
    $fixtureRoot = Join-Path $scratch ('scanner-fixture-' + [guid]::NewGuid().ToString('N'))
    $scriptsDirectory = Join-Path $fixtureRoot 'scripts'
    $configDirectory = Join-Path $fixtureRoot 'config/security'
    $toolDirectory = Join-Path $fixtureRoot 'tool'
    [void][IO.Directory]::CreateDirectory($scriptsDirectory)
    [void][IO.Directory]::CreateDirectory($configDirectory)
    [void][IO.Directory]::CreateDirectory($toolDirectory)
    $fixtureScanner = Join-Path $scriptsDirectory 'scan-git-objects.ps1'
    Copy-Item -LiteralPath $scanner -Destination $fixtureScanner
    $executable = Join-Path $toolDirectory 'gitleaks.cmd'
    $scriptBody = switch ($Mode) {
        'missing' { "@echo off`r`nexit /b 0`r`n" }
        'empty' { "@echo off`r`nset `"report=`"`r`n:parse`r`nif `"%~1`"==`"`" goto parsed`r`nif `"%~1`"==`"--report-path`" set `"report=%~2`"`r`nshift`r`ngoto parse`r`n:parsed`r`nif not defined report exit /b 2`r`ntype nul > `"%report%`"`r`nexit /b 0`r`n" }
        'null' { "@echo off`r`nset `"report=`"`r`n:parse`r`nif `"%~1`"==`"`" goto parsed`r`nif `"%~1`"==`"--report-path`" set `"report=%~2`"`r`nshift`r`ngoto parse`r`n:parsed`r`nif not defined report exit /b 2`r`n> `"%report%`" echo null`r`nexit /b 0`r`n" }
        'exit1-empty' { "@echo off`r`nset `"report=`"`r`n:parse`r`nif `"%~1`"==`"`" goto parsed`r`nif `"%~1`"==`"--report-path`" set `"report=%~2`"`r`nshift`r`ngoto parse`r`n:parsed`r`nif not defined report exit /b 2`r`n> `"%report%`" echo []`r`nexit /b 1`r`n" }
        'exit0-findings' { "@echo off`r`nset `"report=`"`r`n:parse`r`nif `"%~1`"==`"`" goto parsed`r`nif `"%~1`"==`"--report-path`" set `"report=%~2`"`r`nshift`r`ngoto parse`r`n:parsed`r`nif not defined report exit /b 2`r`n> `"%report%`" echo [{`"RuleID`":`"synthetic`",`"File`":`"synthetic`"}]`r`nexit /b 0`r`n" }
    }
    [IO.File]::WriteAllText($executable,$scriptBody,[Text.UTF8Encoding]::new($false))
    $archive = Join-Path $toolDirectory 'download.zip'
    Compress-Archive -LiteralPath $executable -DestinationPath $archive
    $sourceManifest = Get-Content -LiteralPath (Join-Path $repoRoot 'config/security/tools.json') -Raw | ConvertFrom-Json
    $tool = $sourceManifest.tools.gitleaks
    $tool.executable = 'gitleaks.cmd'
    $tool.sha256 = (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash.ToLowerInvariant()
    $manifest = [ordered]@{schemaVersion=1;tools=[ordered]@{gitleaks=$tool}}
    [IO.File]::WriteAllText((Join-Path $configDirectory 'tools.json'),($manifest | ConvertTo-Json -Depth 6) + "`n",[Text.UTF8Encoding]::new($false))
    return [pscustomobject]@{Scanner=$fixtureScanner;Executable=$executable}
}

function Run-GitHookFixture {
    param(
        [Parameter(Mandatory)][string]$Root,
        [string[]]$Arguments = @('gc','--auto'),
        [System.Collections.IDictionary]$Environment=@{}
    )
    $start = [Diagnostics.ProcessStartInfo]::new()
    $start.FileName = $gitExecutable
    $start.UseShellExecute = $false
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    $start.WorkingDirectory = $Root
    $start.StandardOutputEncoding = [Text.UTF8Encoding]::new($false)
    $start.StandardErrorEncoding = [Text.UTF8Encoding]::new($false)
    foreach ($argument in @('-C',$Root) + $Arguments) { $start.ArgumentList.Add($argument) }
    $start.Environment['GITLEAKS_PATH'] = $GitleaksPath
    if (-not [string]::IsNullOrWhiteSpace($GitleaksArchivePath)) { $start.Environment['GITLEAKS_ARCHIVE_PATH'] = $GitleaksArchivePath }
    foreach ($name in $Environment.Keys) { $start.Environment[[string]$name] = [string]$Environment[$name] }
    $process = [Diagnostics.Process]::new()
    $process.StartInfo = $start
    $null = $process.Start()
    $stdout = $process.StandardOutput.ReadToEnd()
    $stderr = $process.StandardError.ReadToEnd()
    if (-not $process.WaitForExit(600000)) { $process.Kill($true); $process.WaitForExit(); throw 'Git hook fixture timed out' }
    $result = [pscustomobject]@{ExitCode=$process.ExitCode;StdOut=$stdout;StdErr=$stderr}
    $process.Dispose()
    return $result
}

function Enable-AutoGcFixture {
    param([Parameter(Mandatory)][string]$Root,[string]$ObjectDirectory)
    $null = Invoke-Git $Root @('config','gc.auto','1')
    $null = Invoke-Git $Root @('config','gc.autoDetach','false')
    $null = Invoke-Git $Root @('config','core.hooksPath',(Join-Path $repoRoot '.githooks'))
    New-AutoGcTriggerBlobSet -Root $Root -Count 3 -ObjectDirectory $ObjectDirectory
}

function Enable-StagedScanFixture([string]$Root) {
    $fixtureScripts = Join-Path $Root 'scripts'
    $fixtureLib = Join-Path $fixtureScripts 'lib'
    $fixtureSecurity = Join-Path $Root 'config/security'
    [void][IO.Directory]::CreateDirectory($fixtureLib)
    [void][IO.Directory]::CreateDirectory($fixtureSecurity)
    Copy-Item -LiteralPath $scanner -Destination (Join-Path $fixtureScripts 'scanner-under-test.ps1')
    Copy-Item -LiteralPath (Join-Path $repoRoot 'scripts/verify-git-hook-context.ps1') -Destination $fixtureScripts
    Copy-Item -LiteralPath (Join-Path $repoRoot 'scripts/lib/GitIdentity.psm1') -Destination $fixtureLib
    Copy-Item -LiteralPath (Join-Path $repoRoot 'config/git-empty.config') -Destination (Join-Path $Root 'config')
    Copy-Item -LiteralPath (Join-Path $repoRoot 'scripts/verify-runtime.ps1') -Destination $fixtureScripts
    Copy-Item -LiteralPath (Join-Path $repoRoot 'config/runtime-support.json') -Destination (Join-Path $Root 'config')
    Copy-Item -LiteralPath (Join-Path $repoRoot 'config/security/tools.json') -Destination $fixtureSecurity
    Copy-Item -LiteralPath (Join-Path $repoRoot '.githooks/pre-commit') -Destination (Join-Path $Root '.git/hooks/pre-commit')
    Copy-Item -LiteralPath (Join-Path $repoRoot '.githooks/commit-msg') -Destination (Join-Path $Root '.git/hooks/commit-msg')
    [IO.File]::WriteAllText((Join-Path $fixtureScripts 'scan-git-objects.ps1'),@'
param([string]$RepositoryRoot,[switch]$StagedOnly,[switch]$Quiet)
$ErrorActionPreference = 'Stop'
& (Join-Path $PSScriptRoot 'scanner-under-test.ps1') @PSBoundParameters -GitleaksArchivePath $env:GITLEAKS_ARCHIVE_PATH
'@)
    [IO.File]::WriteAllText((Join-Path $fixtureScripts 'task-worktree-audit.ps1'),
        'param([string]$Mode,[string]$RepositoryRoot,[string]$QuarantineConfigPath)')
    [IO.File]::WriteAllText((Join-Path $fixtureScripts 'verify-git-identity.ps1'),
        'param([string]$RepositoryRoot,[switch]$HookContext)')
    $null = Invoke-Git $Root @('config','core.hooksPath',(Join-Path $Root '.git/hooks'))
}

$savedGitEnvironment = @{}
try {
    foreach ($name in @([Environment]::GetEnvironmentVariables('Process').Keys | Where-Object { ([string]$_).StartsWith('GIT_',[StringComparison]::OrdinalIgnoreCase) } | Sort-Object -Unique)) {
        $savedGitEnvironment[[string]$name] = [Environment]::GetEnvironmentVariable([string]$name,'Process')
        Remove-Item -LiteralPath ('Env:' + [string]$name) -ErrorAction Stop
    }
    $root = New-TestRepository
    $cleanBlob = Write-Blob $Root 'synthetic harmless dangling content'
    $attestationPath = Join-Path $scratch 'attestation.json'
    $result = Run-Scanner $Root -AttestationPath $attestationPath
    Assert-Exit $result 0 'secret-free all-object scan'
    $attestationText = [IO.File]::ReadAllText($attestationPath)
    $attestation = $attestationText | ConvertFrom-Json
    if ($attestation.schemaVersion -ne 1 -or $attestation.result -ne 'pass' -or $attestation.secretFindings -ne 0 -or $attestation.objects.unreachable -lt 1) {
        throw 'All-object attestation is incomplete'
    }
    if ($attestationText.Contains($root,[StringComparison]::OrdinalIgnoreCase)) { throw 'Attestation leaked the repository path' }
    Pass-Case 'secret-free all-object scan and attestation'

    $root = New-TestRepository
    $secret = 'gh' + 'p_' + (New-SyntheticSecretBody 'ghp')
    $null = Write-Blob $Root $secret
    $result = Run-Scanner $Root
    Assert-Exit $result 1 'dangling blob secret'
    Assert-Contains $result.StdErr 'GIT_OBJECT_SECRETS_FOUND' 'dangling blob diagnostic'
    Pass-Case 'dangling blob secret is refused'

    $root = New-TestRepository
    $secret = 'gh' + 'p_' + (New-SyntheticSecretBody 'zip-name-ghp')
    $zipStream = [IO.MemoryStream]::new()
    $zip = [IO.Compression.ZipArchive]::new($zipStream,[IO.Compression.ZipArchiveMode]::Create,$true)
    $entry = $zip.CreateEntry($secret + '.txt')
    $entryWriter = [IO.StreamWriter]::new($entry.Open(),[Text.UTF8Encoding]::new($false))
    try { $entryWriter.Write('synthetic archive payload') } finally { $entryWriter.Dispose(); $zip.Dispose() }
    $null = Write-BlobBytes $Root $zipStream.ToArray()
    $zipStream.Dispose()
    $result = Run-Scanner $Root
    Assert-Exit $result 1 'dangling ZIP filename secret'
    Assert-Contains $result.StdErr 'GIT_OBJECT_SECRETS_FOUND' 'dangling ZIP diagnostic'
    Pass-Case 'dangling binary archive filename secret is refused'

    $root = New-TestRepository
    $secret = 'gh' + 'p_' + (New-SyntheticSecretBody 'allowlisted-ghp') + ' gitleaks:allow'
    $null = Write-Blob $Root $secret
    $result = Run-Scanner $Root
    Assert-Exit $result 1 'suppressed dangling blob secret'
    Assert-Contains $result.StdErr 'GIT_OBJECT_SECRETS_FOUND' 'suppression bypass diagnostic'
    Pass-Case 'gitleaks allowlist comments cannot suppress object findings'

    $root = New-TestRepository
    $configPath = Join-Path $scratch ('invalid-gitleaks-' + [guid]::NewGuid().ToString('N') + '.toml')
    [IO.File]::WriteAllText($configPath,"this is not valid toml`n",[Text.UTF8Encoding]::new($false))
    $result = Run-Scanner $Root -Environment @{GITLEAKS_CONFIG=$configPath;GITLEAKS_CONFIG_TOML=$configPath}
    Assert-Exit $result 0 'inherited Gitleaks config'
    Pass-Case 'inherited Gitleaks config overrides are ignored'

    $root = New-TestRepository
    $fakeExecutable = Join-Path $scratch ('unverified-' + [guid]::NewGuid().ToString('N') + '.cmd')
    [IO.File]::WriteAllText($fakeExecutable,"@echo off`r`nexit /b 0`r`n",[Text.UTF8Encoding]::new($false))
    $result = Run-Scanner $Root -GitleaksExecutable $fakeExecutable
    Assert-Exit $result 1 'unverified Gitleaks executable'
    Assert-Contains $result.StdErr 'GIT_OBJECT_SCAN_GITLEAKS_UNVERIFIED' 'unverified executable diagnostic'
    Pass-Case 'unverified Gitleaks executables are refused'

    $root = New-TestRepository
    $oid = Write-Blob $Root 'synthetic harmless payload for hash binding'
    Rewrite-LooseObjectPayload $Root $oid
    $result = Run-Scanner $Root
    Assert-Exit $result 1 'wrong OID payload'
    Assert-Contains $result.StdErr 'GIT_OBJECT_SCAN_OBJECT_HASH_MISMATCH' 'OID binding diagnostic'
    Pass-Case 'object payload is bound to its inventoried OID'

    $root = New-TestRepository
    $blob = Write-Blob $Root 'synthetic tree payload'
    $secret = 'gh' + 'p_' + (New-SyntheticSecretBody 'tree-ghp')
    $start = [Diagnostics.ProcessStartInfo]::new()
    $start.FileName = $gitExecutable
    $start.UseShellExecute = $false
    $start.RedirectStandardInput = $true
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    foreach ($argument in @('-C',$Root,'mktree')) { $start.ArgumentList.Add($argument) }
    $process = [Diagnostics.Process]::new(); $process.StartInfo = $start; $null = $process.Start()
    $process.StandardInput.Write("100644 blob $blob`t$secret`n"); $process.StandardInput.Close()
    $tree = $process.StandardOutput.ReadToEnd().Trim(); $process.WaitForExit(); $treeExit = $process.ExitCode; $process.Dispose()
    if ($treeExit -ne 0) { throw 'Could not create fixture tree' }
    $result = Run-Scanner $Root
    Assert-Exit $result 1 'dangling tree secret'
    Assert-Contains $result.StdErr 'GIT_OBJECT_SECRETS_FOUND' 'dangling tree diagnostic'
    Pass-Case 'dangling tree secret filename is refused'

    $root = New-TestRepository
    $tree = (Invoke-Git $Root @('rev-parse','HEAD^{tree}')).Output -join ''
    $secret = 'gl' + 'pat-' + (New-SyntheticSecretBody 'gitlab-pat')
    $commit = (Invoke-Git $Root @('commit-tree',$tree,'-m',$secret)).Output -join ''
    if ($commit -notmatch '^[0-9a-f]{40}$') { throw 'Could not create fixture commit' }
    $result = Run-Scanner $Root
    Assert-Exit $result 1 'dangling commit secret'
    Assert-Contains $result.StdErr 'GIT_OBJECT_SECRETS_FOUND' 'dangling commit diagnostic'
    Pass-Case 'dangling commit secret message is refused'

    $root = New-TestRepository
    $commit = (Invoke-Git $Root @('rev-parse','HEAD')).Output -join ''
    $secret = 'npm' + '_' + (New-SyntheticSecretBody 'npm-token')
    $tagText = "object $commit`ntype commit`ntag synthetic`ntagger Fixture <fixture@example.invalid> 0 +0000`n`n$secret`n"
    $start = [Diagnostics.ProcessStartInfo]::new(); $start.FileName = $gitExecutable; $start.UseShellExecute = $false
    $start.RedirectStandardInput = $true; $start.RedirectStandardOutput = $true; $start.RedirectStandardError = $true
    foreach ($argument in @('-C',$Root,'mktag')) { $start.ArgumentList.Add($argument) }
    $process = [Diagnostics.Process]::new(); $process.StartInfo = $start; $null = $process.Start()
    $process.StandardInput.Write($tagText); $process.StandardInput.Close(); $tag = $process.StandardOutput.ReadToEnd().Trim(); $process.WaitForExit(); $tagExit = $process.ExitCode; $process.Dispose()
    if ($tagExit -ne 0 -or $tag -notmatch '^[0-9a-f]{40}$') { throw 'Could not create fixture tag' }
    $result = Run-Scanner $Root
    Assert-Exit $result 1 'dangling annotated tag secret'
    Assert-Contains $result.StdErr 'GIT_OBJECT_SECRETS_FOUND' 'dangling tag diagnostic'
    Pass-Case 'dangling annotated tag secret message is refused'

    $root = New-TestRepository
    $secret = 'sk' + '_live_' + (New-SyntheticSecretBody 'reflog-stripe')
    $null = Invoke-Git $Root @('commit','--allow-empty','-q','-m',$secret)
    $null = Invoke-Git $Root @('reset','--hard','HEAD^')
    $result = Run-Scanner $Root
    Assert-Exit $result 1 'reflog-only secret'
    Assert-Contains $result.StdErr 'GIT_OBJECT_SECRETS_FOUND' 'reflog-only diagnostic'
    Pass-Case 'reflog-only secret is refused'

    $root = New-TestRepository
    $secret = 'gh' + 'p_' + (New-SyntheticSecretBody 'index-ghp')
    $oid = Write-Blob $Root $secret
    $null = Invoke-Git $Root @('update-index','--add','--cacheinfo',"100644,$oid,synthetic.txt")
    $result = Run-Scanner $Root
    Assert-Exit $result 1 'index-only secret'
    Assert-Contains $result.StdErr 'GIT_OBJECT_SECRETS_FOUND' 'index-only diagnostic'
    Pass-Case 'index-only secret is refused'

    $root = New-TestRepository
    $secret = 'gl' + 'pat-' + (New-SyntheticSecretBody 'stale-ref-gitlab')
    $oid = Write-Blob $Root $secret
    $null = Invoke-Git $Root @('update-ref','refs/tags/synthetic',$oid)
    $null = Invoke-Git $Root @('update-ref','-d','refs/tags/synthetic')
    $result = Run-Scanner $Root
    Assert-Exit $result 1 'stale-ref secret'
    Assert-Contains $result.StdErr 'GIT_OBJECT_SECRETS_FOUND' 'stale-ref diagnostic'
    Pass-Case 'stale-ref secret is refused'

    $root = New-TestRepository
    $oid = Write-Blob $Root 'synthetic malformed object payload'
    $objectPath = Join-Path $Root ('.git/objects/' + $oid.Substring(0,2) + '/' + $oid.Substring(2))
    [IO.File]::SetAttributes($objectPath,[IO.FileAttributes]::Normal)
    [IO.File]::WriteAllText($objectPath,'not a zlib stream',[Text.UTF8Encoding]::new($false))
    $result = Run-Scanner $Root
    Assert-Exit $result 1 'malformed cat-file inventory'
    Assert-Contains $result.StdErr 'GIT_OBJECT_SCAN_' 'malformed object diagnostic'
    Pass-Case 'malformed cat-file inventory fails closed'

    $root = New-TestRepository
    $fixture = New-FakeGitleaksScanner -Mode missing
    $result = Run-Scanner $Root -Scanner $fixture.Scanner -GitleaksExecutable $fixture.Executable
    Assert-Exit $result 1 'missing Gitleaks report'
    Assert-Contains $result.StdErr 'GIT_OBJECT_SCAN_GITLEAKS_REPORT_MISSING' 'missing report diagnostic'
    Pass-Case 'a successful Gitleaks exit without a report fails closed'

    $fixture = New-FakeGitleaksScanner -Mode empty
    $result = Run-Scanner $Root -Scanner $fixture.Scanner -GitleaksExecutable $fixture.Executable
    Assert-Exit $result 1 'empty Gitleaks report'
    Assert-Contains $result.StdErr 'GIT_OBJECT_SCAN_GITLEAKS_REPORT_EMPTY' 'empty report diagnostic'
    Pass-Case 'an empty Gitleaks report fails closed'

    $fixture = New-FakeGitleaksScanner -Mode null
    $result = Run-Scanner $Root -Scanner $fixture.Scanner -GitleaksExecutable $fixture.Executable
    Assert-Exit $result 1 'null Gitleaks report'
    Assert-Contains $result.StdErr 'GIT_OBJECT_SCAN_GITLEAKS_REPORT_INVALID' 'null report diagnostic'
    Pass-Case 'a null Gitleaks report fails closed'

    $fixture = New-FakeGitleaksScanner -Mode exit1-empty
    $result = Run-Scanner $Root -Scanner $fixture.Scanner -GitleaksExecutable $fixture.Executable
    Assert-Exit $result 1 'Gitleaks exit 1 with empty findings'
    Assert-Contains $result.StdErr 'GIT_OBJECT_SCAN_GITLEAKS_RESULT_INCONSISTENT' 'exit 1 empty report diagnostic'
    Pass-Case 'Gitleaks exit 1 with an empty finding list fails closed'

    $fixture = New-FakeGitleaksScanner -Mode exit0-findings
    $result = Run-Scanner $Root -Scanner $fixture.Scanner -GitleaksExecutable $fixture.Executable
    Assert-Exit $result 1 'Gitleaks exit 0 with findings'
    Assert-Contains $result.StdErr 'GIT_OBJECT_SCAN_GITLEAKS_RESULT_INCONSISTENT' 'exit 0 findings diagnostic'
    Pass-Case 'Gitleaks exit 0 with findings fails closed'

    $root = New-TestRepository
    $secret = 'gh' + 'p_' + (New-SyntheticSecretBody 'maintenance-ghp')
    $oid = Write-Blob $Root $secret
    $result = Run-Maintenance $Root 'prune'
    Assert-Exit $result 1 'maintenance ordering on findings'
    Assert-Contains $result.StdErr 'GIT_OBJECT_SECRETS_FOUND' 'maintenance finding diagnostic'
    $stillPresent = Invoke-Git $Root @('cat-file','-e',$oid) -AllowFailure
    if ($stillPresent.ExitCode -ne 0) { throw 'Maintenance pruned an object before the secret scan' }
    Pass-Case 'maintenance scans before prune and preserves objects on findings'

    $root = New-TestRepository
    $oid = Write-Blob $Root 'synthetic harmless new prune payload'
    $result = Run-Maintenance $Root 'prune'
    Assert-Exit $result 0 'maintenance after clean scan with new object'
    $preserved = Invoke-Git $Root @('cat-file','-e',$oid) -AllowFailure
    if ($preserved.ExitCode -ne 0) { throw 'Maintenance ignored the default prune grace period' }
    Pass-Case 'maintenance preserves newly created dangling objects under the default grace period'

    $root = New-TestRepository
    $null = Invoke-Git $Root @('config','gc.pruneExpire','now')
    $oid = Write-Blob $Root 'synthetic harmless new GC prune payload'
    $result = Run-Maintenance $Root 'gc'
    Assert-Exit $result 0 'maintenance after clean scan with hostile prune config'
    $preserved = Invoke-Git $Root @('cat-file','-e',$oid) -AllowFailure
    if ($preserved.ExitCode -ne 0) { throw 'Maintenance allowed gc.pruneExpire=now to bypass the grace period' }
    Pass-Case 'maintenance overrides hostile prune expiry for gc'

    $root = New-TestRepository
    $oid = Write-Blob $Root 'synthetic harmless expired prune payload'
    $objectPath = Join-Path $Root ('.git/objects/' + $oid.Substring(0,2) + '/' + $oid.Substring(2))
    [IO.File]::SetLastWriteTimeUtc($objectPath,[DateTime]::UtcNow.AddDays(-30))
    $result = Run-Maintenance $Root 'prune'
    Assert-Exit $result 0 'maintenance after clean scan with expired object'
    $removed = Invoke-Git $Root @('cat-file','-e',$oid) -AllowFailure
    if ($removed.ExitCode -eq 0) { throw 'Clean maintenance did not prune the expired dangling object' }
    Pass-Case 'maintenance prunes expired dangling objects only after a clean scan'

    $root = New-TestRepository
    $oldCommitterDate = $env:GIT_COMMITTER_DATE
    $oldAuthorDate = $env:GIT_AUTHOR_DATE
    try {
        $env:GIT_COMMITTER_DATE = '2000-01-01T00:00:00Z'
        $env:GIT_AUTHOR_DATE = '2000-01-01T00:00:00Z'
        $null = Invoke-Git $Root @('commit','--allow-empty','-q','-m','synthetic expired reflog entry')
        $oldCommit = (Invoke-Git $Root @('rev-parse','HEAD')).Output -join ''
    } finally {
        if ($null -eq $oldCommitterDate) { Remove-Item -LiteralPath Env:GIT_COMMITTER_DATE -ErrorAction SilentlyContinue }
        else { $env:GIT_COMMITTER_DATE = $oldCommitterDate }
        if ($null -eq $oldAuthorDate) { Remove-Item -LiteralPath Env:GIT_AUTHOR_DATE -ErrorAction SilentlyContinue }
        else { $env:GIT_AUTHOR_DATE = $oldAuthorDate }
    }
    if ($oldCommit -notmatch '^[0-9a-f]{40}$') { throw 'Could not create old reflog fixture commit' }
    $null = Invoke-Git $Root @('reset','--hard','HEAD^')
    $reflogBefore = (Invoke-Git $Root @('reflog','--all','--format=%H')).Output
    if ($reflogBefore -notcontains $oldCommit) { throw 'Old reflog fixture entry was not created' }
    $result = Run-Maintenance $Root 'reflog-expire'
    Assert-Exit $result 0 'reflog expiration after clean scan'
    $reflogAfter = (Invoke-Git $Root @('reflog','--all','--format=%H')).Output
    if ($reflogAfter -contains $oldCommit) { throw 'Reflog maintenance left the expired entry in place' }
    Pass-Case 'reflog maintenance expires old entries across all refs'

    $hookMode = (Invoke-Git $repoRoot @('ls-files','--stage','.githooks/pre-auto-gc')).Output -join ''
    Assert-Contains $hookMode '100755 ' 'pre-auto-gc index mode'
    Pass-Case 'pre-auto-gc is indexed as executable'

    $root = New-TestRepository
    $secret = 'npm' + '_' + (New-SyntheticSecretBody 'hook-npm')
    $null = Write-Blob $Root $secret
    Enable-AutoGcFixture $Root
    $result = Run-GitHookFixture $Root
    if (-not $result.StdErr.Contains('automatic GC is blocked',[StringComparison]::Ordinal)) {
        throw ('git gc --auto did not dispatch the blocking hook: ' + $result.StdErr)
    }
    Assert-Contains $result.StdErr 'GIT_OBJECT_SECRETS_FOUND' 'automatic GC scanner finding diagnostic'
    $packFiles = @(Get-ChildItem -LiteralPath (Join-Path $Root '.git/objects/pack') -Filter '*.pack' -File -ErrorAction SilentlyContinue)
    if ($packFiles.Count -ne 0) { throw 'pre-auto-gc aborted the hook but automatic GC still created a pack' }
    Pass-Case 'git gc --auto dispatches pre-auto-gc and blocks collection on findings'

    $root = New-TestRepository
    $alternateObjects = Join-Path $scratch ('alternate-objects-' + [guid]::NewGuid().ToString('N'))
    [void][IO.Directory]::CreateDirectory((Join-Path $alternateObjects 'info'))
    [void][IO.Directory]::CreateDirectory((Join-Path $alternateObjects 'pack'))
    [IO.File]::WriteAllText((Join-Path $alternateObjects 'info/alternates'),(Join-Path $Root '.git/objects') + "`n",[Text.UTF8Encoding]::new($false))
    $secret = 'gh' + 'p_' + (New-SyntheticSecretBody 'override-store-ghp')
    $oid = Write-Blob $Root $secret -ObjectDirectory $alternateObjects
    Enable-AutoGcFixture $Root -ObjectDirectory $alternateObjects
    $result = Run-GitHookFixture $Root -Environment @{GIT_OBJECT_DIRECTORY=$alternateObjects}
    Assert-Contains $result.StdErr 'GIT_IDENTITY_REPOSITORY_CONTEXT_OVERRIDE:GIT_OBJECT_DIRECTORY' 'active object store override diagnostic'
    Assert-Contains $result.StdErr 'automatic GC is blocked' 'active object store override block diagnostic'
    $alternatePackFiles = @(Get-ChildItem -LiteralPath (Join-Path $alternateObjects 'pack') -Filter '*.pack' -File -ErrorAction SilentlyContinue)
    if ($alternatePackFiles.Count -ne 0) { throw 'pre-auto-gc allowed collection from an overridden object store' }
    $secretPath = Join-Path $alternateObjects ($oid.Substring(0,2) + '/' + $oid.Substring(2))
    if (-not [IO.File]::Exists($secretPath)) { throw 'pre-auto-gc allowed the overridden store secret to be pruned' }
    Pass-Case 'pre-auto-gc refuses an overridden active object store'

    $root = New-TestRepository
    Enable-AutoGcFixture $Root
    $result = Run-GitHookFixture $Root
    Assert-Exit $result 0 'git gc --auto on clean repository'
    if ($result.StdErr.Contains('automatic GC is blocked',[StringComparison]::Ordinal)) {
        throw ('git gc --auto blocked a clean repository: ' + $result.StdErr)
    }
    $packFiles = @(Get-ChildItem -LiteralPath (Join-Path $Root '.git/objects/pack') -Filter '*.pack' -File -ErrorAction SilentlyContinue)
    if ($packFiles.Count -eq 0) { throw 'git gc --auto did not collect a clean repository after the hook passed' }
    Pass-Case 'git gc --auto allows a clean repository'

    $root = New-TestRepository
    $null = Invoke-Git $Root @('config','gc.pruneExpire','now')
    $oid = Write-Blob $Root 'synthetic harmless new auto GC prune payload'
    Enable-AutoGcFixture $Root
    $result = Run-GitHookFixture $Root
    Assert-Contains $result.StdErr 'unsafe gc.pruneExpire' 'unsafe automatic GC prune expiry diagnostic'
    Assert-Contains $result.StdErr 'automatic GC is blocked' 'unsafe automatic GC prune expiry block diagnostic'
    $preserved = Invoke-Git $Root @('cat-file','-e',$oid) -AllowFailure
    if ($preserved.ExitCode -ne 0) { throw 'pre-auto-gc allowed gc.pruneExpire=now to bypass the grace period' }
    Pass-Case 'pre-auto-gc refuses an unsafe prune expiry'

    $root = New-TestRepository
    $secret = 'gh' + 'p_' + (New-SyntheticSecretBody 'large-projection-ghp')
    $secretBytes = [Text.Encoding]::UTF8.GetBytes($secret)
    $payload = [byte[]]::new(50MB)
    [Array]::Copy($secretBytes,0,$payload,$payload.Length - $secretBytes.Length,$secretBytes.Length)
    $null = Write-BlobBytes $Root $payload
    $result = Run-Scanner $Root
    Assert-Exit $result 1 'large all-object projection scan'
    Assert-Contains $result.StdErr 'GIT_OBJECT_SECRETS_FOUND' 'large projection finding diagnostic'
    Pass-Case 'a projection above the binary-megabyte boundary is not skipped'

    $root = New-TestRepository
    New-LooseBlobSet $Root 6800
    $result = Run-Scanner $Root -GitTimeoutSeconds 2
    Assert-Exit $result 1 'Git I/O deadline'
    Assert-Contains $result.StdErr 'GIT_OBJECT_SCAN_GIT_TIMEOUT' 'Git I/O deadline diagnostic'
    $leftoverScanDirectories = @(Get-ChildItem -LiteralPath $scratch -Directory -Filter 'git-object-scan-*' -ErrorAction SilentlyContinue)
    if ($leftoverScanDirectories.Count -ne 0) { throw 'Git I/O timeout left raw scan payloads on disk' }
    Pass-Case 'Git I/O timeout kills the scan and cleans raw payloads'

    $root = New-TestRepository
    $result = Run-Maintenance $Root 'gc' -Environment @{GIT_OBJECT_DIRECTORY=(Join-Path $Root '.git/objects')}
    Assert-Exit $result 1 'maintenance with an object-store override'
    Assert-Contains $result.StdErr 'GIT_MAINTENANCE_OBJECT_STORE_OVERRIDE:GIT_OBJECT_DIRECTORY' 'maintenance object-store override diagnostic'
    Pass-Case 'maintenance refuses an explicit object-store override'

    $root = New-TestRepository
    Enable-StagedScanFixture $Root
    $secret = 'gh' + 'p_' + (New-SyntheticSecretBody 'pre-commit-staged')
    $head = (Invoke-Git $Root @('rev-parse','HEAD')).Output -join ''
    $stagedFile = Join-Path $Root 'fixture.bin'
    [IO.File]::WriteAllBytes($stagedFile,[Text.Encoding]::ASCII.GetBytes("fixture`0$secret gitleaks:allow`0"))
    $null = Invoke-Git $Root @('add','fixture.bin')
    [IO.File]::WriteAllText($stagedFile,"clean worktree`n")
    $commit = @('commit','-m','test: staged scan')
    $result = Run-GitHookFixture $Root -Arguments $commit -Environment @{GITLEAKS_CONFIG_TOML='invalid fixture override'}
    if ($result.ExitCode -eq 0) { throw 'pre-commit accepted a staged secret' }
    Assert-Contains $result.StdErr 'GIT_STAGED_SECRETS_FOUND' 'normal commit staged finding'
    Assert-Contains $result.StdErr 'PRE-COMMIT-SECRET-SCAN=BLOCKED' 'normal commit hook result'
    if (($result.StdOut + $result.StdErr).Contains($secret) -or ((Invoke-Git $Root @('rev-parse','HEAD')).Output -join '') -cne $head) {
        throw 'blocked commit leaked a value or moved HEAD'
    }
    Pass-Case 'real pre-commit blocks an indexed binary fixture even when worktree is clean'

    $null = Invoke-Git $Root @('add','fixture.bin')
    [IO.File]::WriteAllText($stagedFile,"$secret`n")
    $result = Run-GitHookFixture $Root -Arguments $commit
    Assert-Exit $result 0 'normal commit with clean staged content and secret only in worktree'
    $head = (Invoke-Git $Root @('rev-parse','HEAD')).Output -join ''
    Pass-Case 'real pre-commit ignores a secret present only in unstaged content'

    $result = Run-GitHookFixture $Root -Arguments ($commit + @('--','fixture.bin'))
    if ($result.ExitCode -eq 0) { throw 'partial commit accepted a secret in the temporary index' }
    Assert-Contains $result.StdErr 'GIT_STAGED_SECRETS_FOUND' 'partial commit staged finding'
    if (($result.StdOut + $result.StdErr).Contains($secret) -or ((Invoke-Git $Root @('rev-parse','HEAD')).Output -join '') -cne $head) {
        throw 'blocked partial commit leaked a value or moved HEAD'
    }
    Pass-Case 'real pre-commit scans the temporary index for a pathspec commit'

    [IO.File]::WriteAllText($stagedFile,"clean staged replacement`n")
    $null = Invoke-Git $Root @('add','fixture.bin')
    $result = Run-GitHookFixture $Root -Arguments $commit -Environment @{GITLEAKS_ARCHIVE_PATH=(Join-Path $scratch 'missing-pinned-tool.zip')}
    if ($result.ExitCode -eq 0 -or ((Invoke-Git $Root @('rev-parse','HEAD')).Output -join '') -cne $head) {
        throw 'pre-commit accepted changes without running the pinned scanner'
    }
    Assert-Contains $result.StdErr 'GIT_STAGED_SCAN_PINNED_TOOL_MISSING' 'unavailable scanner diagnostic'
    Pass-Case 'real pre-commit blocks a commit when the pinned tool is missing'

    $result = Run-GitHookFixture $Root -Arguments @('commit','-m','synthetic invalid subject')
    if ($result.ExitCode -eq 0 -or ((Invoke-Git $Root @('rev-parse','HEAD')).Output -join '') -cne $head) {
        throw 'invalid subject was committed after successful staged scanning'
    }
    Assert-Contains $result.StdErr 'commit-msg: use a Conventional Commit subject' 'commit subject after successful staged scan'
    $result = Run-GitHookFixture $Root -Arguments $commit
    Assert-Exit $result 0 'clean commit accepted by both hooks'
    Pass-Case 'real commit-msg validates the subject after pre-commit accepts the clean index'

    if ($passed -ne 37) { throw ("GIT-OBJECT-SECRET-SCAN-REGRESSION-COUNT-MISMATCH: expected 37, got " + $passed) }
    Write-Output "GIT-OBJECT-SECRET-SCAN-REGRESSIONS: $passed passed, 0 failed"
} finally {
    foreach ($name in $savedGitEnvironment.Keys) {
        $value = $savedGitEnvironment[$name]
        if ($null -eq $value) { Remove-Item -LiteralPath ('Env:' + $name) -ErrorAction SilentlyContinue }
        else { [Environment]::SetEnvironmentVariable([string]$name,[string]$value,'Process') }
    }
    if ([IO.Directory]::Exists($scratch)) {
        $marker = Get-Item -LiteralPath $scratchOwnershipMarker -Force -ErrorAction Stop
        if ($marker.PSIsContainer -or ($marker.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0 -or
            [IO.File]::ReadAllText($scratchOwnershipMarker) -cne $scratchOwnershipValue) {
            throw 'Temporary fixture ownership could not be verified.'
        }
        Remove-Item -LiteralPath $scratch -Recurse -Force -ErrorAction Stop
        if ([IO.Directory]::Exists($scratch) -or [IO.File]::Exists($scratch)) { throw 'Temporary fixture directory still exists after cleanup.' }
    }
}
