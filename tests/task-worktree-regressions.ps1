#Requires -Version 7.6
[CmdletBinding()]
param([string]$TempRoot = [IO.Path]::GetTempPath())

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
$root = [IO.Path]::GetFullPath($TempRoot)
. (Join-Path $PSScriptRoot 'git-fixture-temp.ps1')
$fixtureOwned = $false
$scratch = Join-Path $root ('Проверка-worktree-Git-' + [guid]::NewGuid().ToString('N'))
$admin = Join-Path $scratch 'admin'
$seed = Join-Path $scratch 'seed'
$remote = Join-Path $scratch 'remote.git'
$mainTree = Join-Path $admin '.worktrees/T-018'
$registeredMainTree = Join-Path $admin '.worktrees/main'
$quarantineTree = Join-Path $admin '.worktrees/T-013'
$scriptPath = Join-Path (Split-Path $PSScriptRoot -Parent) 'scripts/task-worktree-audit.ps1'
$hooksPath = Join-Path (Split-Path $PSScriptRoot -Parent) '.githooks'
$configPath = Join-Path $scratch 'quarantine.json'
$repoRoot = Split-Path $PSScriptRoot -Parent
$utf8 = [Text.UTF8Encoding]::new($false)
$fixtureEmptyConfig = Join-Path $scratch 'fixture-empty.config'
$passed = 0

function Invoke-Git {
    param([string]$Directory,[string[]]$Arguments)
    $git = (Get-Command git -ErrorAction Stop).Source
    $result = Invoke-NativeProcess $git (@('-C',$Directory) + $Arguments)
    if ($result.ExitCode -ne 0) {
        $details = [string]::Join([Environment]::NewLine,@($result.Output,$result.Error | Where-Object { -not [string]::IsNullOrWhiteSpace([string]$_) }))
        throw ('TASK_WORKTREE_FIXTURE_GIT_FAILED:' + ($Arguments -join ' ') + [Environment]::NewLine + $details)
    }
    return $result.Output.Trim()
}
function Write-Text([string]$Path,[string]$Text) {
    [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($Path)) | Out-Null
    [IO.File]::WriteAllText($Path,$Text,$utf8)
}
function Invoke-NativeProcess([string]$Executable,[string[]]$Arguments,[switch]$PreserveGitContext,[switch]$HookProcess,[string]$WorkingDirectory) {
    $start = [Diagnostics.ProcessStartInfo]::new()
    $start.FileName = $Executable
    $start.UseShellExecute = $false
    if (-not [string]::IsNullOrWhiteSpace($WorkingDirectory)) { $start.WorkingDirectory = $WorkingDirectory }
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    $start.StandardOutputEncoding = [Text.Encoding]::UTF8
    $start.StandardErrorEncoding = $start.StandardOutputEncoding
    foreach ($argument in $Arguments) { $start.ArgumentList.Add($argument) }
    if (-not $PreserveGitContext) {
        foreach ($name in @($start.Environment.Keys | Where-Object { ([string]$_).StartsWith('GIT_',[StringComparison]::OrdinalIgnoreCase) })) {
            $null = $start.Environment.Remove([string]$name)
        }
    }
    if (-not $HookProcess) {
        $start.Environment['GIT_CONFIG_NOSYSTEM'] = '1'
        $start.Environment['GIT_CONFIG_GLOBAL'] = $fixtureEmptyConfig
    }
    $process = [Diagnostics.Process]::new()
    $process.StartInfo = $start
    $null = $process.Start()
    $stdoutTask = $process.StandardOutput.ReadToEndAsync()
    $stderrTask = $process.StandardError.ReadToEndAsync()
    $process.WaitForExit()
    return [pscustomobject]@{ ExitCode=$process.ExitCode; Output=$stdoutTask.Result; Error=$stderrTask.Result }
}
function Invoke-Audit([string]$Mode='Audit',[string]$RepositoryRoot=$mainTree) {
    $pwsh = (Get-Command pwsh -ErrorAction Stop).Source
    return Invoke-NativeProcess $pwsh @('-NoLogo','-NoProfile','-File',$scriptPath,'-Mode',$Mode,'-RepositoryRoot',$RepositoryRoot,'-QuarantineConfigPath',$configPath) -PreserveGitContext
}
function Assert-AuditExit([int]$Expected,[string]$Label) {
    $result = Invoke-Audit
    if ($result.ExitCode -ne $Expected) { throw ($Label + ': expected exit ' + $Expected + ', got ' + $result.ExitCode + '; ' + $result.Output + $result.Error) }
    return $result
}
function Write-QuarantineConfig([string]$Path,[string]$Head,[string]$Content,[string]$RelativePath='README.md') {
    $relative = $RelativePath
    $file = Join-Path $Path $relative
    Write-Text $file $Content
    $hash = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant()
    $manifest = [Text.UTF8Encoding]::new($false).GetBytes($relative + ' ' + $hash)
    $sha = [Security.Cryptography.SHA256]::Create()
    try { $digest = ([Convert]::ToHexString($sha.ComputeHash($manifest))).ToLowerInvariant() }
    finally { $sha.Dispose() }
    $record = @{
        id='T-013'; relativeWorktree='.worktrees/T-013'; branch='task/T-013-agent-orchestration-research'; head=$Head
        manifestFormat=1; manifestSize=$manifest.Length; manifestSha256=$digest; paths=@($relative); disposition='read-only-source'
    }
    $json = @{schemaVersion=1;quarantines=@($record)} | ConvertTo-Json -Depth 5
    [IO.File]::WriteAllText($configPath,$json,$utf8)
    return $Content
}
function Case([string]$Name,[scriptblock]$Action) {
    & $Action
    $script:passed++
    Write-Output ('PASS: ' + $Name)
}

try {
    New-GitFixtureTempDirectory $scratch
    $fixtureOwned = $true
    [IO.File]::WriteAllText($fixtureEmptyConfig,"# Isolated regression fixture config.`n",$utf8)
    $configlessBare = Join-Path $scratch 'configless.git'
    Invoke-Git $scratch @('init','--bare','--quiet',$configlessBare) | Out-Null
    Remove-Item -LiteralPath (Join-Path $configlessBare 'config')
    $configlessRejected = $false
    try { Assert-GitFixtureTempRoot $configlessBare }
    catch {
        if ($_.Exception.Message -notlike '*Git fixture TempRoot must be outside every Git repository*') { throw }
        $configlessRejected = $true
    }
    if (-not $configlessRejected) { throw 'Git recognized a bare repository without config but fixture admission accepted it' }
    Write-Output 'PASS: direct fixture rejects a bare repository without config'

    Case 'fixture directory treats brackets literally and refuses reuse' {
        $literalRoot = Join-Path $scratch 'parent[1]'
        $fixture = Join-Path $literalRoot 'child'
        [IO.Directory]::CreateDirectory($literalRoot) | Out-Null
        New-GitFixtureTempDirectory $fixture
        $marker = Join-Path $fixture '.fixture-owner'
        if ([IO.File]::ReadAllText($marker) -cne 'child') { throw 'Literal fixture marker missing' }
        $refused = $false
        try { New-GitFixtureTempDirectory $fixture }
        catch {
            if ($_.FullyQualifiedErrorId -notlike 'DirectoryExist,*') { throw }
            $refused = $true
        }
        if (-not $refused) { throw 'Existing fixture directory was reused' }
        Remove-GitFixtureTempDirectory $fixture
        if ([IO.Directory]::Exists($fixture)) { throw 'Literal fixture directory still exists' }
    }

    Case 'native Git diagnostics preserve UTF-8 under console code page 866' {
        $git = (Get-Command git -ErrorAction Stop).Source
        $probe = 'Кириллица'
        $missing = Join-Path $scratch $probe
        $previousEncoding = [Console]::OutputEncoding
        try {
            [Console]::OutputEncoding = [Text.Encoding]::GetEncoding(866)
            $output = Invoke-NativeProcess $git @('-c',"fixture.probe=$probe",'config','--get','fixture.probe')
            if ($output.ExitCode -ne 0 -or $output.Output.TrimEnd() -cne $probe) {
                throw 'Git stdout lost UTF-8 characters'
            }
            $failure = Invoke-NativeProcess $git @('-C',$missing,'status')
            if ($failure.ExitCode -eq 0 -or -not $failure.Error.Contains($probe,[StringComparison]::Ordinal)) {
                throw 'Git stderr lost UTF-8 characters'
            }
        } finally {
            [Console]::OutputEncoding = $previousEncoding
        }
    }

    Case 'portable hook VerifyOnly accepts Unicode paths under CP866 and UTF-8' {
        $unicodeRepo = Join-Path $scratch 'portable-unicode'
        Invoke-Git $scratch @('init','--quiet',$unicodeRepo) | Out-Null
        $pwsh = (Get-Command pwsh -ErrorAction Stop).Source
        $installer = Join-Path $repoRoot 'scripts/github/install-portable-hooks.ps1'
        $arguments = @('-NoLogo','-NoProfile','-File',$installer,'-RepositoryRoot',$unicodeRepo)
        $savedEncoding = [Console]::OutputEncoding
        try {
            [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
            $installed = Invoke-NativeProcess $pwsh $arguments
            if ($installed.ExitCode -ne 0) { throw ('PORTABLE_HOOK_FIXTURE_INSTALL_FAILED: ' + $installed.Error) }
            foreach ($codePage in @(866,65001)) {
                [Console]::OutputEncoding = [Text.Encoding]::GetEncoding($codePage)
                $verified = Invoke-NativeProcess $pwsh ($arguments + '-VerifyOnly')
                if ($verified.ExitCode -ne 0 -or -not $verified.Output.Contains('portable canonical Git hook shims verified')) {
                    throw ("PORTABLE_HOOK_UNICODE_VERIFY_FAILED: CP$codePage " + $verified.Error)
                }
            }
        } finally {
            [Console]::OutputEncoding = $savedEncoding
        }
    }

    Invoke-Git $scratch @('init','--bare','--quiet',$admin) | Out-Null
    Invoke-Git $scratch @('init','--bare','--quiet',$remote) | Out-Null
    Invoke-Git $scratch @('init','--quiet',$seed) | Out-Null
    Invoke-Git $seed @('config','user.name','Synthetic Fixture') | Out-Null
    Invoke-Git $seed @('config','user.email','fixture@example.invalid') | Out-Null
    Write-Text (Join-Path $seed '.gitignore') ('.worktrees/' + [Environment]::NewLine)
    Write-Text (Join-Path $seed 'README.md') ('base' + [Environment]::NewLine)
    Write-Text (Join-Path $seed 'данные/снимок.txt') ('baseline' + [Environment]::NewLine)
    Write-Text (Join-Path $seed 'config/worktree-quarantine.json') '{"schemaVersion":1,"quarantines":[]}'
    Copy-Item -LiteralPath (Join-Path $repoRoot 'config/git-empty.config') -Destination (Join-Path $seed 'config/git-empty.config')

    Invoke-Git $seed @('add','.') | Out-Null
    Invoke-Git $seed @('commit','--quiet','-m','test: seed lifecycle fixture') | Out-Null
    Invoke-Git $seed @('branch','-M','main') | Out-Null
    Invoke-Git $seed @('remote','add','admin',$admin) | Out-Null
    Invoke-Git $seed @('push','--quiet','admin','main') | Out-Null
    Invoke-Git $seed @('remote','add','target',$remote) | Out-Null
    Invoke-Git $seed @('push','--quiet','target','main') | Out-Null
    Invoke-Git $admin @('symbolic-ref','HEAD','refs/heads/main') | Out-Null
    Invoke-Git $admin @('config','extensions.worktreeConfig','true') | Out-Null
    Invoke-Git $admin @('config','user.name','Synthetic Fixture') | Out-Null
    Invoke-Git $admin @('config','user.email','fixture@example.invalid') | Out-Null
    Invoke-Git $admin @('remote','add','origin',$remote) | Out-Null
    [IO.Directory]::CreateDirectory((Split-Path $mainTree -Parent)) | Out-Null
    Invoke-Git $admin @('worktree','add','--quiet','-b','task/T-018-worktree-guard',$mainTree,'main') | Out-Null
    Invoke-Git $mainTree @('config','--worktree','core.bare','false') | Out-Null
    [IO.Directory]::CreateDirectory((Split-Path $quarantineTree -Parent)) | Out-Null
    Invoke-Git $admin @('worktree','add','--quiet','-b','task/T-013-agent-orchestration-research',$quarantineTree,'main') | Out-Null
    Invoke-Git $quarantineTree @('config','--worktree','core.bare','false') | Out-Null
    Invoke-Git $admin @('worktree','add','--quiet',$registeredMainTree,'main') | Out-Null
    Invoke-Git $registeredMainTree @('config','--worktree','core.bare','false') | Out-Null
    [IO.Directory]::CreateDirectory((Join-Path $mainTree 'scripts/lib')) | Out-Null
    Copy-Item -LiteralPath $scriptPath -Destination (Join-Path $mainTree 'scripts/task-worktree-audit.ps1')
    Copy-Item -LiteralPath (Join-Path $repoRoot 'scripts/lib/GitIdentity.psm1') -Destination (Join-Path $mainTree 'scripts/lib/GitIdentity.psm1')
    Invoke-Git $mainTree @('add','scripts/task-worktree-audit.ps1','scripts/lib/GitIdentity.psm1') | Out-Null
    Invoke-Git $mainTree @('commit','--quiet','-m','test: add audit script fixture') | Out-Null
    $emptyConfig = @{schemaVersion=1;quarantines=@()} | ConvertTo-Json -Depth 5
    [IO.File]::WriteAllText($configPath,$emptyConfig,$utf8)

    Case 'production quarantine registry remains empty' {
        $productionConfig = Get-Content -LiteralPath (Join-Path $repoRoot 'config/worktree-quarantine.json') -Raw | ConvertFrom-Json
        if ($productionConfig.schemaVersion -ne 1 -or @($productionConfig.quarantines).Count -ne 0) { throw 'PRODUCTION_QUARANTINE_REGISTRY_MUST_BE_EMPTY' }
    }
    Case 'clean registered worktrees and registered main directory pass audit' {
        $result = Assert-AuditExit 0 'CLEAN_AUDIT'
        if ($result.Output -notmatch 'WORKTREE-AUDIT=PASS') { throw 'CLEAN_AUDIT_MARKER_MISSING' }

        Invoke-Git $admin @('worktree','remove','--force',$registeredMainTree) | Out-Null
        [IO.Directory]::CreateDirectory($registeredMainTree) | Out-Null
        $preserved = Join-Path $registeredMainTree 'preserve.txt'
        Write-Text $preserved 'synthetic unregistered main directory'
        try {
            $result = Assert-AuditExit 1 'UNREGISTERED_MAIN_DIRECTORY_AUDIT'
            if ($result.Output -notmatch 'unexpected physical directory in task directory root: main') { throw 'UNREGISTERED_MAIN_DIRECTORY_REASON_MISSING' }
            if (-not (Test-Path -LiteralPath $preserved -PathType Leaf)) { throw 'UNREGISTERED_MAIN_DIRECTORY_DATA_CHANGED' }
        }
        finally {
            $worktreesRoot = [IO.Path]::GetFullPath((Join-Path $admin '.worktrees')).TrimEnd('\','/') + [IO.Path]::DirectorySeparatorChar
            $registeredMainFullPath = [IO.Path]::GetFullPath($registeredMainTree)
            if (-not $registeredMainFullPath.StartsWith($worktreesRoot,[StringComparison]::OrdinalIgnoreCase)) { throw 'REGISTERED_MAIN_FIXTURE_PATH_INVALID' }
            if (Test-Path -LiteralPath $registeredMainFullPath) { Remove-Item -LiteralPath $registeredMainFullPath -Recurse -Force }
            Invoke-Git $admin @('worktree','add','--quiet',$registeredMainTree,'main') | Out-Null
            Invoke-Git $registeredMainTree @('config','--worktree','core.bare','false') | Out-Null
        }
    }
    Case 'audit subprocess isolates system and global Git config' {
        $auditSource = [IO.File]::ReadAllText($scriptPath)
        $identitySource = [IO.File]::ReadAllText((Join-Path $repoRoot 'scripts/lib/GitIdentity.psm1'))
        $combinedSource = $auditSource + "`n" + $identitySource
        if ($combinedSource -notmatch "GIT_CONFIG_NOSYSTEM.*1") { throw 'AUDIT_SYSTEM_GIT_CONFIG_ISOLATION_MISSING' }
        if (-not $combinedSource.Contains("config/git-empty.config")) { throw 'AUDIT_EMPTY_GIT_CONFIG_PATH_MISSING' }
        if (-not $combinedSource.Contains("['GIT_CONFIG_GLOBAL'] = `$emptyConfig")) { throw 'AUDIT_GLOBAL_GIT_CONFIG_ISOLATION_MISSING' }
        if ($combinedSource -notmatch "--no-pager") { throw 'AUDIT_PAGER_ISOLATION_MISSING' }
        if ($combinedSource -notmatch "--no-optional-locks") { throw 'AUDIT_OPTIONAL_LOCK_ISOLATION_MISSING' }
        if ($combinedSource -notmatch "'-c','core\.fsmonitor=false'") { throw 'AUDIT_REPOSITORY_FSMONITOR_ISOLATION_MISSING' }
        foreach ($required in @(
            'function Assert-NoReparseAncestors',
            '$repositoryRootFull = Assert-NoReparseAncestors',
            '$currentRoot = Assert-NoReparseAncestors',
            '$commonDir = Assert-NoReparseAncestors',
            '$adminRoot = Assert-NoReparseAncestors',
            '$pathFull = Assert-NoReparseAncestors -Path $Path -RequireFile',
            '$config = Read-QuarantineConfig $QuarantineConfigPath',
            'else { Read-QuarantineConfig $canonicalPath }',
            '$treePath = Assert-NoReparseAncestors'
        )) {
            if (-not $auditSource.Contains($required)) { throw ('AUDIT_REPARSE_GUARD_MISSING:' + $required) }
        }
    }
    Case 'audit never executes repository-local fsmonitor commands' {
        $marker = Join-Path $scratch 'local-fsmonitor-ran.txt'
        $hookScript = Join-Path $scratch 'local-fsmonitor.ps1'
        $markerLiteral = $marker.Replace("'","''")
        $hookText = "[IO.File]::WriteAllText('$markerLiteral','invoked')" + [Environment]::NewLine + "'0'" + [Environment]::NewLine + "''" + [Environment]::NewLine
        Write-Text $hookScript $hookText
        $hookCommand = 'pwsh -NoLogo -NoProfile -File "' + $hookScript + '"'
        Invoke-Git $mainTree @('config','--worktree','core.fsmonitor',$hookCommand) | Out-Null
        $result = Invoke-Audit
        if ($result.ExitCode -ne 0 -or $result.Output -notmatch 'WORKTREE-AUDIT=PASS') {
            throw ('LOCAL_FSMONITOR_AUDIT_FAILED:' + $result.Output + $result.Error)
        }
        if (Test-Path -LiteralPath $marker) { throw 'AUDIT_EXECUTED_REPOSITORY_LOCAL_FSMONITOR' }
        Invoke-Git $mainTree @('config','--worktree','--unset-all','core.fsmonitor') | Out-Null
    }
    Case 'quarantine registry rejects rooted and traversal paths' {
        $head = Invoke-Git $quarantineTree @('rev-parse','HEAD')
        foreach ($unsafePath in @('../outside.txt',(Join-Path $scratch 'outside.txt'))) {
            $record = @{
                id='T-013'; relativeWorktree='.worktrees/T-013'; branch='task/T-013-agent-orchestration-research'; head=$head
                manifestFormat=1; manifestSize=1; manifestSha256=('0' * 64); paths=@($unsafePath); disposition='read-only-source'
            }
            $json = @{schemaVersion=1;quarantines=@($record)} | ConvertTo-Json -Depth 5
            [IO.File]::WriteAllText($configPath,$json,$utf8)
            $result = Invoke-Audit
            $details = [string]::Join([Environment]::NewLine,@($result.Output,$result.Error))
            if ($result.ExitCode -eq 0 -or $details -notmatch 'WORKTREE_AUDIT_QUARANTINE_PATH_INVALID') {
                throw ('UNSAFE_QUARANTINE_PATH_ACCEPTED:' + $unsafePath + ':' + $details)
            }
        }
        [IO.File]::WriteAllText($configPath,$emptyConfig,$utf8)
    }
    Case 'audit defaults root to script location from unrelated working directory' {
        $pwsh = (Get-Command pwsh -ErrorAction Stop).Source
        $fixtureScript = Join-Path $mainTree 'scripts/task-worktree-audit.ps1'
        $result = Invoke-NativeProcess $pwsh @('-NoLogo','-NoProfile','-File',$fixtureScript,'-Mode','Audit') -PreserveGitContext -WorkingDirectory $scratch
        if ($result.ExitCode -ne 0) { throw ('SCRIPT_ROOT_DEFAULT_FAILED: ' + $result.Output + $result.Error) }
        if ($result.Output -notmatch 'WORKTREE-AUDIT=PASS') { throw ('SCRIPT_ROOT_DEFAULT_MARKER_MISSING: ' + $result.Output + $result.Error) }
        Invoke-Git $mainTree @('rm','--quiet','scripts/task-worktree-audit.ps1','scripts/lib/GitIdentity.psm1') | Out-Null
        Invoke-Git $mainTree @('commit','--quiet','-m','test: remove audit script fixture') | Out-Null
    }
    Case 'missing registered worktree blocks without deleting its data' {
        $parked = Join-Path $scratch 'parked-quarantine-worktree'
        Move-Item -LiteralPath $quarantineTree -Destination $parked
        try {
            $result = Assert-AuditExit 1 'MISSING_WORKTREE_AUDIT'
            if ($result.Output -notmatch 'registered worktree missing or prunable') { throw 'MISSING_WORKTREE_REASON_MISSING' }
            if (-not (Test-Path -LiteralPath (Join-Path $parked 'README.md') -PathType Leaf)) { throw 'MISSING_WORKTREE_DATA_CHANGED' }
        }
        finally { if (Test-Path -LiteralPath $parked -PathType Container) { Move-Item -LiteralPath $parked -Destination $quarantineTree } }
    }
    Case 'task directory without Git registration blocks admission' {
        $orphan = Join-Path $admin '.worktrees/T-019'
        [IO.Directory]::CreateDirectory($orphan) | Out-Null
        Write-Text (Join-Path $orphan 'preserve.txt') 'synthetic orphan'
        try {
            $result = Assert-AuditExit 1 'ORPHAN_WORKTREE_AUDIT'
            if ($result.Output -notmatch 'unregistered task directory detected: T-019') { throw 'ORPHAN_WORKTREE_REASON_MISSING' }
            if (-not (Test-Path -LiteralPath (Join-Path $orphan 'preserve.txt') -PathType Leaf)) { throw 'ORPHAN_WORKTREE_DATA_CHANGED' }
        }
        finally { if (Test-Path -LiteralPath $orphan -PathType Container) { Remove-Item -LiteralPath $orphan -Recurse -Force } }
    }
    Case 'unexpected and extended physical task directories are blocked without cleanup' {
        foreach ($name in @('T-019-extra','scratch','T-1000','t-020')) {
            $orphan = Join-Path (Join-Path $admin '.worktrees') $name
            [IO.Directory]::CreateDirectory($orphan) | Out-Null
            Write-Text (Join-Path $orphan 'preserve.txt') 'synthetic orphan'
            try {
                $result = Assert-AuditExit 1 ('UNEXPECTED_DIRECTORY_AUDIT_' + $name)
                $expected = if ($name -match '^T-\d{3,}$') { 'unregistered task directory detected' } else { 'unexpected physical directory in task directory root' }
                if ($result.Output -notmatch [regex]::Escape($expected)) { throw ('UNEXPECTED_DIRECTORY_REASON_MISSING:' + $name) }
                if (-not (Test-Path -LiteralPath (Join-Path $orphan 'preserve.txt') -PathType Leaf)) { throw ('UNEXPECTED_DIRECTORY_DATA_CHANGED:' + $name) }
            }
            finally { if (Test-Path -LiteralPath $orphan -PathType Container) { Remove-Item -LiteralPath $orphan -Recurse -Force } }
        }
    }
    Case 'variable-width task directory and branch IDs must match' {
        $wideTree = Join-Path $admin '.worktrees/T-1000'
        Invoke-Git $admin @('worktree','add','--quiet','-b','task/T-1000-width',$wideTree,'main') | Out-Null
        Invoke-Git $wideTree @('config','--worktree','core.bare','false') | Out-Null
        try {
            $clean = Assert-AuditExit 0 'WIDE_TASK_ID_AUDIT'
            if ($clean.Output -notmatch 'CLEAN: \.worktrees/T-1000') { throw 'WIDE_TASK_ID_CLEAN_MARKER_MISSING' }
            Invoke-Git $wideTree @('branch','-m','task/T-1001-worktree-mismatch') | Out-Null
            try {
                $result = Assert-AuditExit 1 'WIDE_TASK_ID_MISMATCH_AUDIT'
                if ($result.Output -notmatch 'task branch/worktree ID mismatch') { throw 'WIDE_TASK_ID_MISMATCH_REASON_MISSING' }
            }
            finally { Invoke-Git $wideTree @('branch','-m','task/T-1000-width') | Out-Null }
        }
        finally { Invoke-Git $admin @('worktree','remove','--force',$wideTree) | Out-Null }
    }
    Case 'pre-push parser accepts wider task IDs and rejects malformed refs' {
        $prePush = [IO.File]::ReadAllText((Join-Path $repoRoot '.githooks/pre-push'))
        $parserMatch = [regex]::Match($prePush,'(?ms)^parse_task_ref\(\) \{\r?\n.*?^\}')
        if (-not $parserMatch.Success) { throw 'PRE_PUSH_TASK_PARSER_MISSING' }
        $parserPath = Join-Path $scratch 'task-ref-parser.sh'
        $parserScript = @'
#!/bin/sh
set -eu
__PARSER__
parse_task_ref "$1"
printf '%s\n' "$task_id"
'@
        $parserScript = $parserScript.Replace('__PARSER__',$parserMatch.Value).Replace("`r`n","`n")
        [IO.File]::WriteAllText($parserPath,$parserScript,$utf8)
        $shCommand = Get-Command sh -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($shCommand) {
            $sh = $shCommand.Source
        } else {
            $gitExe = (Get-Command git -ErrorAction Stop).Source
            $execPathOutput = @(& git --exec-path 2>$null)
            $sh = $null
            foreach ($startPath in @($gitExe, ([string]($execPathOutput | Select-Object -First 1)).Trim())) {
                if ([string]::IsNullOrWhiteSpace($startPath)) { continue }
                $cursor = [IO.Path]::GetFullPath($startPath)
                if (Test-Path -LiteralPath $cursor -PathType Leaf) { $cursor = [IO.Path]::GetDirectoryName($cursor) }
                while (-not [string]::IsNullOrWhiteSpace($cursor)) {
                    $candidate = Join-Path $cursor 'bin/sh.exe'
                    if (Test-Path -LiteralPath $candidate -PathType Leaf) { $sh = $candidate; break }
                    $parent = [IO.Directory]::GetParent($cursor)
                    if ($null -eq $parent -or $parent.FullName.Equals($cursor, [StringComparison]::OrdinalIgnoreCase)) { break }
                    $cursor = $parent.FullName
                }
                if ($sh) { break }
            }
            if (-not $sh) { throw 'GIT_FOR_WINDOWS_SH_NOT_FOUND' }
        }
        foreach ($case in @(
            @{ Ref='refs/heads/task/T-008'; Exit=0; Id='T-008' }
            @{ Ref='refs/heads/task/T-1000'; Exit=0; Id='T-1000' }
            @{ Ref='refs/heads/task/T-1000-width'; Exit=0; Id='T-1000' }
            @{ Ref='refs/heads/task/T-123456-width'; Exit=0; Id='T-123456' }
            @{ Ref='refs/heads/task/T-1000-123'; Exit=0; Id='T-1000' }
            @{ Ref='refs/heads/task/T-10-width'; Exit=1; Id='' }
            @{ Ref='refs/heads/task/T-1000-'; Exit=1; Id='' }
            @{ Ref='refs/heads/task/T-1000--width'; Exit=1; Id='' }
            @{ Ref='refs/heads/task/T-1000-width-'; Exit=1; Id='' }
            @{ Ref='refs/heads/task/T-1000-Width'; Exit=1; Id='' }
            @{ Ref='refs/heads/task/T-1000-width_name'; Exit=1; Id='' }
            @{ Ref='refs/heads/task/X-1000-width'; Exit=1; Id='' }
            @{ Ref='refs/heads/main'; Exit=1; Id='' }
            @{ Ref='refs/heads/task/T-1000-width--extra'; Exit=1; Id='' }
            @{ Ref='refs/heads/task/T-'; Exit=1; Id='' }
            @{ Ref='refs/heads/task/T-1000--'; Exit=1; Id='' }
        )) {
            $result = Invoke-NativeProcess $sh @($parserPath,$case.Ref)
            if ($result.ExitCode -ne $case.Exit) {
                throw ('PRE_PUSH_TASK_PARSER_EXIT_MISMATCH:' + $case.Ref + ':' + $result.Output + $result.Error)
            }
            if ($case.Exit -eq 0 -and $result.Output.Trim() -cne $case.Id) {
                throw ('PRE_PUSH_TASK_PARSER_ID_MISMATCH:' + $case.Ref + ':' + $result.Output)
            }
        }
    }
    Case 'task branches require matching paths but external diagnostic worktrees remain supported' {
        $diagnostic = Join-Path $scratch 'diagnostic'
        Invoke-Git $admin @('worktree','add','--quiet','--detach',$diagnostic,'main') | Out-Null
        $taskBranchCreated = $false
        try {
            Invoke-Git $diagnostic @('config','--worktree','core.bare','false') | Out-Null
            $null = Assert-AuditExit 0 'EXTERNAL_DIAGNOSTIC_WORKTREE'
            Invoke-Git $diagnostic @('switch','--quiet','-c','task/T-020-external') | Out-Null
            $taskBranchCreated = $true
            $result = Assert-AuditExit 1 'EXTERNAL_TASK_WORKTREE'
            if ($result.Output -notmatch 'task branch/worktree ID mismatch') { throw 'EXTERNAL_TASK_WORKTREE_REASON_MISSING' }
        }
        finally {
            Invoke-Git $admin @('worktree','remove',$diagnostic) | Out-Null
            if ($taskBranchCreated) { Invoke-Git $admin @('branch','-d','task/T-020-external') | Out-Null }
        }
    }
    Case 'fixture Git commands ignore inherited hook context' {
        $gitDir = Invoke-Git $mainTree @('rev-parse','--absolute-git-dir')
        $commonDir = Invoke-Git $mainTree @('rev-parse','--git-common-dir')
        if (-not [IO.Path]::IsPathRooted($commonDir)) { $commonDir = [IO.Path]::GetFullPath((Join-Path $mainTree $commonDir)) }
        $names = @('GIT_DIR','GIT_WORK_TREE','GIT_INDEX_FILE','GIT_COMMON_DIR','GIT_PREFIX','GIT_CONFIG_COUNT','GIT_CONFIG_KEY_0','GIT_CONFIG_VALUE_0')
        $saved = @{}
        foreach ($name in $names) { $saved[$name] = [Environment]::GetEnvironmentVariable($name,'Process') }
        try {
            [Environment]::SetEnvironmentVariable('GIT_DIR',$gitDir,'Process')
            [Environment]::SetEnvironmentVariable('GIT_WORK_TREE',$mainTree,'Process')
            [Environment]::SetEnvironmentVariable('GIT_INDEX_FILE',(Join-Path $gitDir 'index'),'Process')
            [Environment]::SetEnvironmentVariable('GIT_COMMON_DIR',$commonDir,'Process')
            [Environment]::SetEnvironmentVariable('GIT_PREFIX','hook-prefix/','Process')
            [Environment]::SetEnvironmentVariable('GIT_CONFIG_COUNT','1','Process')
            [Environment]::SetEnvironmentVariable('GIT_CONFIG_KEY_0','core.bare','Process')
            [Environment]::SetEnvironmentVariable('GIT_CONFIG_VALUE_0','true','Process')
            if ((Invoke-Git $mainTree @('rev-parse','--is-bare-repository')) -cne 'false') { throw 'FIXTURE_GIT_CONFIG_WAS_NOT_ISOLATED' }
            Invoke-Git $seed @('remote','add','fixture-isolation',$remote) | Out-Null
            if ((Invoke-Git $seed @('remote','get-url','fixture-isolation')) -ne $remote) { throw 'FIXTURE_GIT_CONTEXT_WAS_NOT_ISOLATED' }
            if ((Invoke-Git $admin @('remote')) -contains 'fixture-isolation') { throw 'FIXTURE_GIT_CONTEXT_MUTATED_SIBLING' }
            Invoke-Git $seed @('remote','remove','fixture-isolation') | Out-Null
        }
        finally {
            foreach ($name in $names) {
                if ($null -eq $saved[$name]) { Remove-Item -LiteralPath ('Env:' + $name) -ErrorAction SilentlyContinue }
                else { [Environment]::SetEnvironmentVariable($name,$saved[$name],'Process') }
            }
        }
    }
    Case 'tracked modifications block task admission' {
        Write-Text (Join-Path $mainTree 'README.md') ('modified' + [Environment]::NewLine)
        $result = Assert-AuditExit 1 'TRACKED_DIRTY_AUDIT'
        if ($result.Output -notmatch 'BLOCKED: current task worktree') { throw 'TRACKED_DIRTY_REASON_MISSING' }
        Write-Text (Join-Path $mainTree 'README.md') ('base' + [Environment]::NewLine)
    }
    Case 'untracked files block task admission' {
        Write-Text (Join-Path $mainTree 'untracked.txt') 'synthetic'
        $result = Assert-AuditExit 1 'UNTRACKED_AUDIT'
        if ($result.Output -notmatch 'BLOCKED: current task worktree') { throw 'UNTRACKED_REASON_MISSING' }
        Remove-Item -LiteralPath (Join-Path $mainTree 'untracked.txt') -Force
    }
    Case 'ignored Visual Studio artifacts block task admission' {
        Write-Text (Join-Path $admin 'info/exclude') ('.vs/' + [Environment]::NewLine)
        Write-Text (Join-Path $mainTree '.vs/ProjectSettings.json') '{}'
        $result = Assert-AuditExit 1 'IGNORED_VS_AUDIT'
        if ($result.Output -notmatch 'ignored Visual Studio artifact') { throw 'IGNORED_VS_REASON_MISSING' }
        Remove-Item -LiteralPath (Join-Path $mainTree '.vs') -Recurse -Force
    }
    Case 'nested ignored Visual Studio artifacts block without rejecting ordinary ignored files' {
        $exclude = Join-Path $admin 'info/exclude'
        $originalExclude = [IO.File]::ReadAllBytes($exclude)
        $cache = Join-Path $mainTree '.ignored-fixture'
        try {
            Write-Text $exclude ('.ignored-fixture/' + [Environment]::NewLine)
            Write-Text (Join-Path $cache 'nested/normal.txt') 'synthetic ignored data'
            $null = Assert-AuditExit 0 'IGNORED_PARENT_WITHOUT_VS'
            Write-Text (Join-Path $cache 'nested/.VS/ProjectSettings.json') '{}'
            $result = Assert-AuditExit 1 'NESTED_IGNORED_VS'
            if ($result.Output -notmatch 'ignored Visual Studio artifact') { throw 'NESTED_IGNORED_VS_REASON_MISSING' }
        }
        finally {
            [IO.File]::WriteAllBytes($exclude,$originalExclude)
            if (Test-Path -LiteralPath $cache -PathType Container) { Remove-Item -LiteralPath $cache -Recurse -Force }
        }
    }
    Case 'exact quarantine snapshot is detected as read-only' {
        $head = Invoke-Git $quarantineTree @('rev-parse','HEAD')
        $null = Write-QuarantineConfig -Path $quarantineTree -Head $head -Content ('quarantined' + [Environment]::NewLine)
        $result = Assert-AuditExit 0 'EXACT_QUARANTINE_AUDIT'
        if ($result.Output -notmatch 'QUARANTINED_READ_ONLY') { throw 'QUARANTINE_MARKER_MISSING' }
    }
    Case 'changed quarantine fingerprint blocks admission' {
        Write-Text (Join-Path $quarantineTree 'README.md') ('changed-after-quarantine' + [Environment]::NewLine)
        $result = Assert-AuditExit 1 'CHANGED_QUARANTINE_AUDIT'
        if ($result.Output -notmatch 'BLOCKED: registered dirty sibling worktree') { throw 'CHANGED_QUARANTINE_REASON_MISSING' }
        $null = Write-QuarantineConfig -Path $quarantineTree -Head (Invoke-Git $quarantineTree @('rev-parse','HEAD')) -Content ('quarantined' + [Environment]::NewLine)
    }
    Case 'commit mode permits staged changes but publish mode blocks them' {
        Write-Text (Join-Path $mainTree 'README.md') ('staged' + [Environment]::NewLine)
        Invoke-Git $mainTree @('add','README.md') | Out-Null
        $commit = Invoke-Audit -Mode 'Commit'
        if ($commit.ExitCode -ne 0 -or $commit.Output -notmatch 'STAGED_ONLY') { throw ('STAGED_COMMIT_MODE_FAILED:' + $commit.Output + $commit.Error) }

        Case 'hook Git environment is isolated when checking sibling worktrees' {
            $gitDir = Invoke-Git $mainTree @('rev-parse','--absolute-git-dir')
            $commonDir = Invoke-Git $mainTree @('rev-parse','--git-common-dir')
            if (-not [IO.Path]::IsPathRooted($commonDir)) { $commonDir = [IO.Path]::GetFullPath((Join-Path $mainTree $commonDir)) }
            $names = @('GIT_DIR','GIT_WORK_TREE','GIT_INDEX_FILE','GIT_COMMON_DIR','GIT_PREFIX','GIT_CONFIG_COUNT','GIT_CONFIG_KEY_0','GIT_CONFIG_VALUE_0')
            $saved = @{}
            foreach ($name in $names) { $saved[$name] = [Environment]::GetEnvironmentVariable($name,'Process') }
            try {
                [Environment]::SetEnvironmentVariable('GIT_DIR',$gitDir,'Process')
                [Environment]::SetEnvironmentVariable('GIT_WORK_TREE',$mainTree,'Process')
                [Environment]::SetEnvironmentVariable('GIT_INDEX_FILE',(Join-Path $gitDir 'index'),'Process')
                [Environment]::SetEnvironmentVariable('GIT_COMMON_DIR',$commonDir,'Process')
                [Environment]::SetEnvironmentVariable('GIT_PREFIX','hook-prefix/','Process')
                [Environment]::SetEnvironmentVariable('GIT_CONFIG_COUNT','1','Process')
                [Environment]::SetEnvironmentVariable('GIT_CONFIG_KEY_0','core.bare','Process')
                [Environment]::SetEnvironmentVariable('GIT_CONFIG_VALUE_0','true','Process')
                $hookAudit = Invoke-Audit -Mode 'Commit'
                if ($hookAudit.ExitCode -ne 0 -or $hookAudit.Output -notmatch 'STAGED_ONLY') { throw ('HOOK_GIT_CONTEXT_LEAKED:' + $hookAudit.Output + $hookAudit.Error) }
            }
            finally {
                foreach ($name in $names) { if ($null -eq $saved[$name]) { Remove-Item -LiteralPath ('Env:' + $name) -ErrorAction SilentlyContinue } else { [Environment]::SetEnvironmentVariable($name,$saved[$name],'Process') } }
            }
        }

        $publish = Invoke-Audit -Mode 'Publish'
        if ($publish.ExitCode -eq 0) { throw 'PUBLISH_ACCEPTED_STAGED_RESIDUE' }
        Invoke-Git $mainTree @('reset','--quiet','HEAD','--','README.md') | Out-Null
        Write-Text (Join-Path $mainTree 'README.md') ('base' + [Environment]::NewLine)
    }
    Case 'pre-commit hook refuses to commit the quarantined T-013 branch' {
        $fixtureScripts = Join-Path $quarantineTree 'scripts'
        $fixtureGitIdentity = Join-Path $fixtureScripts 'lib'
        $fixtureGithub = Join-Path $quarantineTree 'config/github'
        [IO.Directory]::CreateDirectory($fixtureGitIdentity) | Out-Null
        [IO.Directory]::CreateDirectory($fixtureGithub) | Out-Null
        Copy-Item -LiteralPath (Join-Path $repoRoot 'scripts/verify-git-hook-context.ps1') -Destination (Join-Path $fixtureScripts 'verify-git-hook-context.ps1')
        Copy-Item -LiteralPath (Join-Path $repoRoot 'scripts/lib/GitIdentity.psm1') -Destination (Join-Path $fixtureGitIdentity 'GitIdentity.psm1')
        Copy-Item -LiteralPath (Join-Path $repoRoot 'config/github/repository.json') -Destination (Join-Path $fixtureGithub 'repository.json')
        Invoke-Git $admin @('config','core.hooksPath',$hooksPath) | Out-Null
        $repoPolicy = Get-Content -LiteralPath (Join-Path $repoRoot 'config/github/repository.json') -Raw | ConvertFrom-Json
        $policyLogin = [string]$repoPolicy.commitIdentity.login
        $policyEmail = [string]$repoPolicy.commitIdentity.userId + '+' + $policyLogin + '@users.noreply.github.com'
        Invoke-Git $quarantineTree @('config','--worktree','user.name',$policyLogin) | Out-Null
        Invoke-Git $quarantineTree @('config','--worktree','user.email',$policyEmail) | Out-Null
        Write-Text (Join-Path $quarantineTree 'README.md') ('staged-forbidden' + [Environment]::NewLine)
        Invoke-Git $quarantineTree @('add','README.md') | Out-Null
        $git = (Get-Command git -ErrorAction Stop).Source
        $result = Invoke-NativeProcess $git @('-C',$quarantineTree,'commit','-m','test: must be blocked') -HookProcess
        $hookText = [string]::Join([Environment]::NewLine,@($result.Output,$result.Error))
        if ($result.ExitCode -eq 0 -or $hookText -notmatch 'T-013 is a read-only recovery source') { throw ('T013_PRECOMMIT_GUARD_FAILED:' + $hookText) }
        Invoke-Git $quarantineTree @('reset','--quiet','HEAD','--','README.md') | Out-Null
        Remove-Item -LiteralPath (Join-Path $fixtureScripts 'verify-git-hook-context.ps1') -Force
        Remove-Item -LiteralPath (Join-Path $fixtureGitIdentity 'GitIdentity.psm1') -Force
        Remove-Item -LiteralPath (Join-Path $fixtureGithub 'repository.json') -Force
        Remove-Item -LiteralPath $fixtureGitIdentity -Force
        Remove-Item -LiteralPath $fixtureScripts -Force
        Remove-Item -LiteralPath $fixtureGithub -Force
        $null = Write-QuarantineConfig -Path $quarantineTree -Head (Invoke-Git $quarantineTree @('rev-parse','HEAD')) -Content ('quarantined' + [Environment]::NewLine)
    }
    Case 'publish mode refuses the quarantined T-013 recovery branch' {
        $result = Invoke-Audit -Mode 'Publish' -RepositoryRoot $quarantineTree
        if ($result.ExitCode -eq 0 -or $result.Output -notmatch 'T-013 is a read-only recovery source and cannot be published') {
            throw ('T013_PUBLISH_GUARD_FAILED:' + $result.Output + $result.Error)
        }
    }
    Case 'dirty sibling worktree blocks publish mode while exact quarantine remains allowed' {
        Remove-Item -LiteralPath (Join-Path $mainTree 'leftover.txt') -Force -ErrorAction SilentlyContinue
        $clean = Invoke-Audit -Mode 'Publish'
        if ($clean.ExitCode -ne 0 -or $clean.Output -notmatch 'QUARANTINED_READ_ONLY') { throw ('EXACT_QUARANTINE_PUBLISH_FAILED:' + $clean.Output + $clean.Error) }
        Write-Text (Join-Path $quarantineTree 'README.md') ('changed-after-recording' + [Environment]::NewLine)
        $dirty = Invoke-Audit -Mode 'Publish'
        if ($dirty.ExitCode -eq 0 -or $dirty.Output -notmatch 'BLOCKED: registered dirty sibling worktree') { throw ('DIRTY_SIBLING_PUBLISH_NOT_BLOCKED:' + $dirty.Output + $dirty.Error) }
        $null = Write-QuarantineConfig -Path $quarantineTree -Head (Invoke-Git $quarantineTree @('rev-parse','HEAD')) -Content ('quarantined' + [Environment]::NewLine)
    }
    Case 'commit and publish hooks invoke the global worktree audit' {
        $preCommitText = [IO.File]::ReadAllText((Join-Path $hooksPath 'pre-commit'))
        $prePushText = [IO.File]::ReadAllText((Join-Path $hooksPath 'pre-push'))
        if ($preCommitText -notmatch 'task-worktree-audit\.ps1.*-Mode Commit') { throw 'PRECOMMIT_AUDIT_WIRING_MISSING' }
        if ($prePushText -notmatch 'task-worktree-audit\.ps1.*-Mode Publish') { throw 'PREPUSH_AUDIT_WIRING_MISSING' }
    }
    Case 'non-ASCII quarantine paths match exact Git status' {
        $relative = 'данные/снимок.txt'
        Write-Text (Join-Path $quarantineTree 'README.md') ('base' + [Environment]::NewLine)
        Write-Text (Join-Path $quarantineTree $relative) ('quarantined unicode path' + [Environment]::NewLine)
        Invoke-Git $quarantineTree @('config','--worktree','core.quotepath','true') | Out-Null
        $head = Invoke-Git $quarantineTree @('rev-parse','HEAD')
        $null = Write-QuarantineConfig -Path $quarantineTree -Head $head -Content ('quarantined unicode path' + [Environment]::NewLine) -RelativePath $relative
        $result = Assert-AuditExit 0 'UNICODE_QUARANTINE_AUDIT'
        if ($result.Output -notmatch 'QUARANTINED_READ_ONLY') { throw ('UNICODE_QUARANTINE_MARKER_MISSING:' + $result.Output + $result.Error) }
    }
    Case 'real pre-commit hook validates commit indexes and repairs identity in bare admin' {
        $testTree = Join-Path $admin '.worktrees/T-019'
        $testBase = Invoke-Git $mainTree @('rev-parse','HEAD')
        Invoke-Git $admin @('worktree','add','--quiet','-b','task/T-019',$testTree,$testBase) | Out-Null
        Invoke-Git $testTree @('config','--worktree','core.bare','false') | Out-Null
        Invoke-Git $admin @('config','core.hooksPath',$hooksPath) | Out-Null

        $testScripts = Join-Path $testTree 'scripts'
        $testLib = Join-Path $testScripts 'lib'
        $testGithub = Join-Path $testTree 'config/github'
        $testGithubScripts = Join-Path $testScripts 'github'
        $testConfig = Join-Path $testTree 'config'
        $testHooks = Join-Path $testTree '.githooks'
        [IO.Directory]::CreateDirectory($testLib) | Out-Null
        [IO.Directory]::CreateDirectory($testGithub) | Out-Null
        [IO.Directory]::CreateDirectory($testGithubScripts) | Out-Null
        [IO.Directory]::CreateDirectory($testHooks) | Out-Null
        Copy-Item -LiteralPath (Join-Path $repoRoot '.githooks/pre-commit') -Destination (Join-Path $testHooks 'pre-commit')
        Copy-Item -LiteralPath (Join-Path $repoRoot '.githooks/pre-push') -Destination (Join-Path $testHooks 'pre-push')
        Copy-Item -LiteralPath $scriptPath -Destination (Join-Path $testScripts 'task-worktree-audit.ps1')
        Copy-Item -LiteralPath (Join-Path $repoRoot 'scripts/verify-git-hook-context.ps1') -Destination (Join-Path $testScripts 'verify-git-hook-context.ps1')
        Copy-Item -LiteralPath (Join-Path $repoRoot 'scripts/verify-git-identity.ps1') -Destination (Join-Path $testScripts 'verify-git-identity.ps1')
        Write-Text (Join-Path $testScripts 'scan-git-objects.ps1') @'
param([string]$RepositoryRoot,[switch]$StagedOnly,[switch]$Quiet)
if (-not $StagedOnly -or -not $Quiet -or $RepositoryRoot -ne (Get-Location).Path) {
    throw 'UNEXPECTED_STAGED_SCAN_INVOCATION'
}
'@
        Copy-Item -LiteralPath (Join-Path $repoRoot 'scripts/github/configure-local.ps1') -Destination (Join-Path $testGithubScripts 'configure-local.ps1')
        Copy-Item -LiteralPath (Join-Path $repoRoot 'scripts/lib/GitIdentity.psm1') -Destination (Join-Path $testLib 'GitIdentity.psm1')
        Copy-Item -LiteralPath (Join-Path $repoRoot 'config/github/repository.json') -Destination (Join-Path $testGithub 'repository.json')
        Copy-Item -LiteralPath (Join-Path $repoRoot 'config/git-empty.config') -Destination (Join-Path $testConfig 'git-empty.config')
        Copy-Item -LiteralPath $configPath -Destination (Join-Path $testConfig 'worktree-quarantine.json')
        Copy-Item -LiteralPath (Join-Path $repoRoot 'scripts/verify-runtime.ps1') -Destination $testScripts
        Copy-Item -LiteralPath (Join-Path $repoRoot 'config/runtime-support.json') -Destination $testConfig

        $policy = Get-Content -LiteralPath (Join-Path $repoRoot 'config/github/repository.json') -Raw | ConvertFrom-Json
        $policyLogin = [string]$policy.commitIdentity.login
        $policyEmail = [string]$policy.commitIdentity.userId + '+' + $policyLogin + '@users.noreply.github.com'
        $originUrl = 'https://github.com/' + [string]$policy.repository + '.git'
        $originFetchBefore = Invoke-Git $admin @('remote','get-url','origin')
        $originPushBefore = Invoke-Git $admin @('remote','get-url','--push','origin')
        Invoke-Git $testTree @('config','--worktree','user.name',$policyLogin) | Out-Null
        Invoke-Git $testTree @('config','--worktree','user.email',$policyEmail) | Out-Null
        Invoke-Git $testTree @('config','--worktree','user.useConfigOnly','true') | Out-Null
        Invoke-Git $testTree @('config','--worktree','etalon.identity.userId',[string]$policy.commitIdentity.userId) | Out-Null
        Invoke-Git $testTree @('config','--worktree','etalon.identity.login',$policyLogin) | Out-Null

        $fixturePaths = @(
            'scripts/task-worktree-audit.ps1',
            'scripts/verify-git-hook-context.ps1',
            'scripts/verify-git-identity.ps1',
            'scripts/scan-git-objects.ps1',
            'scripts/github/configure-local.ps1',
            'scripts/lib/GitIdentity.psm1',
            'config/github/repository.json',
            'scripts/verify-runtime.ps1',
            'config/runtime-support.json',
            'config/git-empty.config',
            '.githooks/pre-commit',
            '.githooks/pre-push',
            'config/worktree-quarantine.json'
        )
        $stageArgs = @('add','--') + $fixturePaths
        Invoke-Git $testTree $stageArgs | Out-Null
        $emptyHooks = Join-Path $scratch 'empty-hooks-real-commit'
        [IO.Directory]::CreateDirectory($emptyHooks) | Out-Null
        Invoke-Git $testTree @('-c',('core.hooksPath=' + $emptyHooks),'commit','--quiet','-m','test: prepare real commit hook fixture') | Out-Null

        $oldAgent = $env:ETALON_AI_AGENT
        $oldIndex = $env:GIT_INDEX_FILE
        $oldPath = $env:Path
        $originTemporarilyChanged = $false
        $ghBin = Join-Path $scratch 'synthetic-gh'
        [IO.Directory]::CreateDirectory($ghBin) | Out-Null
        $ghShim = Join-Path $ghBin 'gh.cmd'
        $ghProfile = Join-Path $ghBin 'user.json'
        $ghProfileJson = [ordered]@{
            login = $policyLogin
            id = [long]$policy.commitIdentity.userId
        } | ConvertTo-Json -Compress
        [IO.File]::WriteAllText($ghProfile,$ghProfileJson + [Environment]::NewLine,$utf8)
        $ghLines = @(
            '@echo off',
            'if /I "%~1"=="api" if /I "%~2"=="--hostname" if /I "%~3"=="github.com" if /I "%~4"=="user" (',
            '  type "%~dp0user.json"',
            '  exit /b 0',
            ')',
            'exit /b 2'
        )
        [IO.File]::WriteAllText($ghShim,([string]::Join([Environment]::NewLine,$ghLines) + [Environment]::NewLine),$utf8)
        $git = (Get-Command git -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
        try {
            Invoke-Git $admin @('remote','set-url','origin',$originUrl) | Out-Null
            $originTemporarilyChanged = $true
            Invoke-Git $admin @('remote','set-url','--push','origin',$originUrl) | Out-Null
            $env:ETALON_AI_AGENT = 'Codex'
            $env:Path = $ghBin + ';' + $env:Path
            $resolvedGh = (Get-Command gh -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
            if (-not [string]::Equals($resolvedGh,$ghShim,[StringComparison]::OrdinalIgnoreCase)) { throw 'SYNTHETIC_GH_SHIM_NOT_SELECTED' }
            $syntheticProfile = @(& $ghShim api --hostname github.com user)
            $syntheticProfileExit = $LASTEXITCODE
            if ($syntheticProfileExit -ne 0 -or $syntheticProfile.Count -ne 1) { throw 'SYNTHETIC_GH_PROFILE_RESPONSE_INVALID' }
            try { $syntheticProfileObject = ConvertFrom-Json -InputObject ([string]$syntheticProfile[0]) -ErrorAction Stop } catch { throw 'SYNTHETIC_GH_PROFILE_JSON_INVALID' }
            if ([string]$syntheticProfileObject.login -cne $policyLogin -or [string]$syntheticProfileObject.id -cne [string]$policy.commitIdentity.userId) { throw 'SYNTHETIC_GH_PROFILE_POLICY_MISMATCH' }
            Remove-Item Env:GIT_INDEX_FILE -ErrorAction SilentlyContinue

            $setupPwsh = (Get-Command pwsh -ErrorAction Stop).Source
            $setupPath = Join-Path $testTree 'scripts/github/configure-local.ps1'
            foreach ($scenario in @(
                @{ Options = @(); Url = ($originUrl + '/') }
                @{ Options = @('--push'); Url = $originUrl.Replace('github.com','GITHUB.com') }
            )) {
                $setOrigin = @('remote','set-url') + $scenario.Options + @('origin')
                Invoke-Git $admin ($setOrigin + @($scenario.Url)) | Out-Null
                try {
                    $setupResult = Invoke-NativeProcess $setupPwsh @('-NoLogo','-NoProfile','-File',$setupPath,'-IdentityOnly') -HookProcess
                    if ($setupResult.ExitCode -eq 0 -or $setupResult.Error -notlike '*origin fetch and push URLs must both match*') {
                        throw ('NONCANONICAL_ORIGIN_WAS_NOT_REJECTED:' + $setupResult.Output + $setupResult.Error)
                    }
                } finally {
                    Invoke-Git $admin ($setOrigin + @($originUrl)) | Out-Null
                }
            }


            $runtimePolicyPath = Join-Path $testConfig 'runtime-support.json'
            $originalRuntimePolicy = [IO.File]::ReadAllBytes($runtimePolicyPath)
            $runtimePolicy = Get-Content -LiteralPath $runtimePolicyPath -Raw | ConvertFrom-Json
            # Exclude the current fixture host through a copy of the policy. The OS and registry stay untouched.
            $runtimePolicy.developerHost.supportedWindowsReleases = @(
                @{ displayVersion = 'fixture-only'; build = 1 }
            )
            $runtimePolicy.ci.build = 1
            $beforeRuntimeHead = Invoke-Git $testTree @('rev-parse','HEAD')
            $previousHookPath = Invoke-Git $admin @('config','--get','core.hooksPath')
            try {
                Invoke-Git $admin @('config','core.hooksPath',$testHooks) | Out-Null
                [IO.File]::WriteAllText($runtimePolicyPath, ($runtimePolicy | ConvertTo-Json -Depth 32) + [char]10, $utf8)
                Invoke-Git $testTree @('add','--','config/runtime-support.json') | Out-Null
                $blocked = Invoke-NativeProcess $git @('-C',$testTree,'commit','-m','test: reject unsupported runtime') -HookProcess
                $blockedText = $blocked.Output + $blocked.Error
                if ($blocked.ExitCode -eq 0) { throw 'REPO_SEC_18_UNSUPPORTED_HOST_CREATED_COMMIT' }
                if ($blockedText -notmatch 'pre-commit: runtime policy blocked commit' -or
                    $blockedText -notmatch 'Developer host must match|CI runtime must be' -or
                    (Invoke-Git $testTree @('rev-parse','HEAD')) -cne $beforeRuntimeHead) {
                    throw ('REPO_SEC_18_UNEXPECTED_RUNTIME_REFUSAL:' + $blockedText)
                }
            } finally {
                [IO.File]::WriteAllBytes($runtimePolicyPath,$originalRuntimePolicy)
                Invoke-Git $testTree @('restore','--staged','--','config/runtime-support.json') | Out-Null
                Invoke-Git $admin @('config','core.hooksPath',$previousHookPath) | Out-Null
            }

            Write-Text (Join-Path $testTree 'README.md') ('real commit -a content' + [Environment]::NewLine)
            $autoStage = Invoke-NativeProcess $git @('-C',$testTree,'commit','-a','-m','test: real commit-a hook') -HookProcess
            if ($autoStage.ExitCode -ne 0) { throw ('REAL_COMMIT_A_HOOK_FAILED:' + $autoStage.Output + $autoStage.Error) }

            Write-Text (Join-Path $testTree 'README.md') ('real pathspec content' + [Environment]::NewLine)
            $pathspec = Invoke-NativeProcess $git @('-C',$testTree,'commit','-m','test: real pathspec hook','--','README.md') -HookProcess
            if ($pathspec.ExitCode -ne 0) { throw ('REAL_PATHSPEC_HOOK_FAILED:' + $pathspec.Output + $pathspec.Error) }

            $remaining = Invoke-Git $testTree @('status','--porcelain=v2')
            if (-not [string]::IsNullOrWhiteSpace($remaining)) { throw ('REAL_HOOK_COMMIT_LEFT_RESIDUE:' + $remaining) }
            $identityOutput = Invoke-Git $testTree @('log','-2','--format=%ae%x09%ce')
            $identityLog = @($identityOutput -split '\r?\n')
            if ($identityLog.Count -ne 2) { throw ('REAL_HOOK_COMMIT_IDENTITY_COUNT_MISMATCH:' + $identityOutput) }
            foreach ($identityEntry in $identityLog) {
                $identityParts = $identityEntry.Split([char]9)
                if ($identityParts.Length -ne 2 -or $identityParts[0] -cne $policyEmail -or $identityParts[1] -cne $policyEmail) {
                    throw ('REAL_HOOK_COMMIT_IDENTITY_MISMATCH:' + $identityOutput)
                }
            }

            $outsideIndex = Join-Path $scratch 'untrusted.index'
            Write-Text $outsideIndex 'synthetic invalid index'
            $env:GIT_INDEX_FILE = $outsideIndex
            $rejected = Invoke-Audit -Mode 'Commit' -RepositoryRoot $testTree
            $rejectionText = [string]::Join([Environment]::NewLine,@($rejected.Output,$rejected.Error))
            if ($rejected.ExitCode -eq 0 -or $rejectionText -notmatch 'WORKTREE_AUDIT_HOOK_INDEX_OUTSIDE_WORKTREE') {
                throw ('UNTRUSTED_COMMIT_INDEX_NOT_REJECTED:' + $rejectionText)
            }

            Remove-Item Env:GIT_INDEX_FILE -ErrorAction SilentlyContinue
            $beforeRepairHead = Invoke-Git $testTree @('rev-parse','HEAD')
            Invoke-Git $testTree @('config','--worktree','user.name','Wrong Fixture') | Out-Null
            Invoke-Git $testTree @('config','--worktree','user.email','wrong@example.invalid') | Out-Null
            Write-Text (Join-Path $testTree 'README.md') ('identity repair fixture' + [Environment]::NewLine)
            Invoke-Git $testTree @('add','README.md') | Out-Null
            $repair = Invoke-NativeProcess $git @('-C',$testTree,'commit','-m','test: real identity repair hook') -HookProcess
            $repairText = [string]::Join([Environment]::NewLine,@($repair.Output,$repair.Error))
            $afterRepairHead = Invoke-Git $testTree @('rev-parse','HEAD')
            if ($repair.ExitCode -eq 0 -or $repairText -notmatch 'worktree identity repaired and verified' -or $afterRepairHead -cne $beforeRepairHead) {
                throw ('REAL_IDENTITY_REPAIR_DID_NOT_BLOCK_FIRST_ATTEMPT:' + $repairText)
            }
            $repairedName = Invoke-Git $testTree @('config','--worktree','--get','user.name')
            $repairedEmail = Invoke-Git $testTree @('config','--worktree','--get','user.email')
            if ($repairedName -cne $policyLogin -or $repairedEmail -cne $policyEmail) { throw 'REAL_IDENTITY_REPAIR_POLICY_MISMATCH' }

            $retry = Invoke-NativeProcess $git @('-C',$testTree,'commit','-m','test: real identity repair hook') -HookProcess
            if ($retry.ExitCode -ne 0) { throw ('REAL_IDENTITY_REPAIR_RETRY_FAILED:' + $retry.Output + $retry.Error) }
            $lastIdentity = Invoke-Git $testTree @('log','-1','--format=%an%x09%ae%x09%cn%x09%ce')
            $expectedLastIdentity = [string]::Join([char]9,@($policyLogin,$policyEmail,$policyLogin,$policyEmail))
            if ($lastIdentity -cne $expectedLastIdentity) { throw ('REAL_IDENTITY_REPAIR_COMMIT_IDENTITY_MISMATCH:' + $lastIdentity) }
            $finalStatus = Invoke-Git $testTree @('status','--porcelain=v2')
            if (-not [string]::IsNullOrWhiteSpace($finalStatus)) { throw ('REAL_IDENTITY_REPAIR_LEFT_RESIDUE:' + $finalStatus) }
        }
        finally {
            if ($originTemporarilyChanged) {
                Invoke-Git $admin @('remote','set-url','origin',$originFetchBefore) | Out-Null
                Invoke-Git $admin @('remote','set-url','--push','origin',$originPushBefore) | Out-Null
            }
            if ($null -eq $oldAgent) { Remove-Item Env:ETALON_AI_AGENT -ErrorAction SilentlyContinue } else { $env:ETALON_AI_AGENT = $oldAgent }
            if ($null -eq $oldIndex) { Remove-Item Env:GIT_INDEX_FILE -ErrorAction SilentlyContinue } else { $env:GIT_INDEX_FILE = $oldIndex }
            $env:Path = $oldPath
        }
    }
    Case 'pre-push hook blocks publishing with untracked residue' {
        Write-Text (Join-Path $mainTree 'task.txt') 'committed task output'
        Invoke-Git $mainTree @('add','task.txt') | Out-Null
        $emptyHooks = Join-Path $scratch 'empty-hooks'
        [IO.Directory]::CreateDirectory($emptyHooks) | Out-Null
        Invoke-Git $mainTree @('-c',('core.hooksPath=' + $emptyHooks),'commit','--quiet','-m','test: create outgoing task commit') | Out-Null
        Write-Text (Join-Path $mainTree 'leftover.txt') 'uncommitted residue'
        $mainHookScripts = Join-Path $mainTree 'scripts'
        $mainHookGitIdentity = Join-Path $mainHookScripts 'lib'
        [IO.Directory]::CreateDirectory($mainHookGitIdentity) | Out-Null
        Copy-Item -LiteralPath (Join-Path $repoRoot 'scripts/verify-git-hook-context.ps1') -Destination (Join-Path $mainHookScripts 'verify-git-hook-context.ps1')
        Copy-Item -LiteralPath (Join-Path $repoRoot 'scripts/lib/GitIdentity.psm1') -Destination (Join-Path $mainHookGitIdentity 'GitIdentity.psm1')
        $mainHookPolicy = Join-Path $mainTree 'config/github'
        [IO.Directory]::CreateDirectory($mainHookPolicy) | Out-Null
        Copy-Item -LiteralPath (Join-Path $repoRoot 'config/github/repository.json') -Destination (Join-Path $mainHookPolicy 'repository.json')
        $git = (Get-Command git -ErrorAction Stop).Source
        $result = Invoke-NativeProcess $git @('-C',$mainTree,'push','origin','task/T-018-worktree-guard') -HookProcess
        if ($result.ExitCode -eq 0 -or $result.Error -notmatch 'current worktree is not clean') { throw ('DIRTY_PREPUSH_GUARD_FAILED:' + $result.Error) }
        Remove-Item -LiteralPath (Join-Path $mainHookGitIdentity 'GitIdentity.psm1') -Force
        Remove-Item -LiteralPath (Join-Path $mainHookScripts 'verify-git-hook-context.ps1') -Force
        Remove-Item -LiteralPath (Join-Path $mainHookPolicy 'repository.json') -Force
        Remove-Item -LiteralPath $mainHookPolicy -Force
        Remove-Item -LiteralPath $mainHookGitIdentity -Force
        Remove-Item -LiteralPath $mainHookScripts -Force
    }

    Case 'portable hook shims block T-013 commit and push without worktree-local hooks' {
        $emptyHooks = Join-Path $scratch 'empty-hooks-portable'
        [IO.Directory]::CreateDirectory($emptyHooks) | Out-Null
        $portableRemote = Join-Path $scratch 'portable-remote.git'
        $portableSeed = Join-Path $scratch 'portable-seed'
        $portableAdmin = Join-Path $scratch 'portable-admin'
        $portableMain = Join-Path $portableAdmin '.worktrees/main'
        $portableOldT013 = Join-Path $portableAdmin '.worktrees/T-013'

        Invoke-Git $scratch @('init','--bare','--quiet',$portableRemote) | Out-Null
        Invoke-Git $scratch @('init','--quiet','-b','main',$portableSeed) | Out-Null
        Invoke-Git $portableSeed @('config','user.name','Fixture Seed') | Out-Null
        Invoke-Git $portableSeed @('config','user.email','fixture@example.invalid') | Out-Null
        Write-Text (Join-Path $portableSeed 'README.md') ('legacy t013 baseline' + [Environment]::NewLine)
        $portableRepoPolicy = @{ commitIdentity = @{ login = 'FixtureOwner'; userId = '1' } } | ConvertTo-Json -Depth 4
        Write-Text (Join-Path $portableSeed 'config/github/repository.json') ($portableRepoPolicy + "`n")
        Invoke-Git $portableSeed @('add','README.md','config/github/repository.json') | Out-Null
        Invoke-Git $portableSeed @('-c',('core.hooksPath=' + $emptyHooks),'commit','--quiet','-m','test: legacy baseline without hooks') | Out-Null
        $legacyCommit = Invoke-Git $portableSeed @('rev-parse','HEAD')
        Invoke-Git $portableSeed @('branch','task/T-013-agent-orchestration-research',$legacyCommit) | Out-Null

        foreach ($rel in @(
            '.githooks/pre-commit',
            '.githooks/pre-push',
            '.githooks/pre-auto-gc',
            '.githooks/commit-msg',
            'scripts/task-worktree-audit.ps1',
            'scripts/verify-git-hook-context.ps1',
            'scripts/verify-git-identity.ps1',
            'scripts/github/configure-local.ps1',
            'scripts/github/install-portable-hooks.ps1',
            'scripts/verify-runtime.ps1',
            'config/runtime-support.json',
            'scripts/lib/GitIdentity.psm1',
            'config/git-empty.config',
            'config/worktree-quarantine.json'
        )) {
            $dest = Join-Path $portableSeed $rel
            [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($dest)) | Out-Null
            Copy-Item -LiteralPath (Join-Path $repoRoot $rel) -Destination $dest
        }
        Invoke-Git $portableSeed @('add','.') | Out-Null
        Invoke-Git $portableSeed @('-c',('core.hooksPath=' + $emptyHooks),'commit','--quiet','-m','test: canonical main with portable hooks') | Out-Null
        $mainCommit = Invoke-Git $portableSeed @('rev-parse','HEAD')
        Invoke-Git $portableSeed @('remote','add','origin',$portableRemote) | Out-Null
        Invoke-Git $portableSeed @('-c',('core.hooksPath=' + $emptyHooks),'push','--quiet','origin','main') | Out-Null

        Invoke-Git $scratch @('clone','--bare','--quiet',$portableRemote,$portableAdmin) | Out-Null
        Invoke-Git $portableAdmin @('fetch','--quiet',$portableSeed,'refs/heads/main:refs/heads/main','refs/heads/task/T-013-agent-orchestration-research:refs/heads/task/T-013-agent-orchestration-research') | Out-Null
        Invoke-Git $portableAdmin @('config','--local','core.bare','true') | Out-Null
        Invoke-Git $portableAdmin @('config','--local','extensions.worktreeconfig','true') | Out-Null
        Invoke-Git $portableAdmin @('config','--local','core.longpaths','true') | Out-Null
        Invoke-Git $portableAdmin @('config','--local','remote.origin.url',$portableRemote) | Out-Null

        Invoke-Git $portableAdmin @('worktree','add','--quiet',$portableMain,'main') | Out-Null
        Invoke-Git $portableMain @('config','--worktree','core.bare','false') | Out-Null
        Invoke-Git $portableAdmin @('worktree','add','--quiet',$portableOldT013,'task/T-013-agent-orchestration-research') | Out-Null
        Invoke-Git $portableOldT013 @('config','--worktree','core.bare','false') | Out-Null
        Invoke-Git $portableOldT013 @('config','--worktree','user.name','FixtureOwner') | Out-Null
        Invoke-Git $portableOldT013 @('config','--worktree','user.email','1+FixtureOwner@users.noreply.github.com') | Out-Null

        if (Test-Path -LiteralPath (Join-Path $portableOldT013 '.githooks')) { throw 'PORTABLE_FIXTURE_T013_UNEXPECTED_HOOKS' }
        if (Test-Path -LiteralPath (Join-Path $portableOldT013 'scripts')) { throw 'PORTABLE_FIXTURE_T013_UNEXPECTED_SCRIPTS' }

        $installer = Join-Path $portableMain 'scripts/github/install-portable-hooks.ps1'
        $pwsh = (Get-Command pwsh -ErrorAction Stop).Source
        $installResult = Invoke-NativeProcess $pwsh @('-NoLogo','-NoProfile','-File',$installer,'-RepositoryRoot',$portableMain)
        if ($installResult.ExitCode -ne 0) { throw ('PORTABLE_HOOK_INSTALL_FAILED:' + $installResult.Output + $installResult.Error) }
        $verifyResult = Invoke-NativeProcess $pwsh @('-NoLogo','-NoProfile','-File',$installer,'-RepositoryRoot',$portableMain,'-VerifyOnly')
        if ($verifyResult.ExitCode -ne 0) { throw ('PORTABLE_HOOK_VERIFY_FAILED:' + $verifyResult.Output + $verifyResult.Error) }

        $verifyArgs = @('-NoLogo','-NoProfile','-File',$installer,'-RepositoryRoot',$portableMain,'-VerifyOnly')
        $trustedArgs = $verifyArgs + @('-TrustedMainSha',$mainCommit)
        $trusted = Invoke-NativeProcess $pwsh $trustedArgs
        if ($trusted.ExitCode -ne 0 -or $trusted.Output -notlike "*trusted main $mainCommit*") {
            throw ('PORTABLE_CANONICAL_VERIFY_FAILED:' + $trusted.Output + $trusted.Error)
        }
        $siblingArgs = @('-NoLogo','-NoProfile','-File',$installer,'-RepositoryRoot',$portableOldT013,'-VerifyOnly','-TrustedMainSha',$mainCommit,'-CanonicalMainRoot')
        $sibling = Invoke-NativeProcess $pwsh ($siblingArgs + $portableMain)
        if ($sibling.ExitCode -ne 0) { throw ('PORTABLE_SIBLING_VERIFY_FAILED:' + $sibling.Error) }
        $unrelated = Invoke-NativeProcess $pwsh ($siblingArgs + $portableSeed)
        if ($unrelated.ExitCode -eq 0 -or $unrelated.Error -notlike '*PORTABLE_HOOK_CANONICAL_REPOSITORY_MISMATCH*') {
            throw 'PORTABLE_VERIFY_ACCEPTED_UNRELATED_CANONICAL_ROOT'
        }
        $wrongHead = Invoke-NativeProcess $pwsh ($verifyArgs + @('-TrustedMainSha',$legacyCommit))
        if ($wrongHead.ExitCode -eq 0 -or $wrongHead.Error -notlike '*PORTABLE_HOOK_TRUSTED_MAIN_MISMATCH*') {
            throw 'PORTABLE_CANONICAL_VERIFY_ACCEPTED_WRONG_HEAD'
        }
        $installedHook = Join-Path $portableAdmin 'hooks/pre-push'
        $originalShim = [IO.File]::ReadAllBytes($installedHook)
        try {
            [IO.File]::WriteAllBytes($installedHook, [byte[]](@(0xef,0xbb,0xbf) + $originalShim))
            $shimDrift = Invoke-NativeProcess $pwsh $verifyArgs
            if ($shimDrift.ExitCode -eq 0 -or $shimDrift.Error -notlike '*PORTABLE_HOOK_SHIM_DRIFT:pre-push*') {
                throw 'PORTABLE_VERIFY_MISSED_BYTE_DRIFT_IN_SHIM'
            }
        } finally {
            [IO.File]::WriteAllBytes($installedHook,$originalShim)
        }
        $canonicalHook = Join-Path $portableMain '.githooks/pre-push'
        $originalHook = [IO.File]::ReadAllBytes($canonicalHook)
        try {
            [IO.File]::AppendAllText($canonicalHook, "`n# benign integrity fixture`n", $utf8)
            $drift = Invoke-NativeProcess $pwsh $trustedArgs
            if ($drift.ExitCode -eq 0 -or $drift.Error -notlike '*PORTABLE_HOOK_CANONICAL_DRIFT:pre-push*') {
                throw 'PORTABLE_CANONICAL_VERIFY_MISSED_BYTE_DRIFT'
            }
        } finally {
            [IO.File]::WriteAllBytes($canonicalHook,$originalHook)
        }
        try {
            Invoke-Git $portableOldT013 @('config','--worktree','core.hooksPath','.githooks') | Out-Null
            $configured = Invoke-NativeProcess $pwsh ($siblingArgs + $portableMain)
            if ($configured.ExitCode -eq 0 -or $configured.Error -notlike '*PORTABLE_HOOK_CORE_HOOKSPATH_STILL_SET*') {
                throw 'PORTABLE_VERIFY_MISSED_WORKTREE_HOOKS_PATH'
            }
        } finally {
            Invoke-Git $portableOldT013 @('config','--worktree','--unset','core.hooksPath') | Out-Null
        }

        $git = (Get-Command git -ErrorAction Stop).Source
        Write-Text (Join-Path $portableOldT013 'README.md') ('mutated legacy t013' + [Environment]::NewLine)
        Invoke-Git $portableOldT013 @('add','README.md') | Out-Null
        $commitBlock = Invoke-NativeProcess $git @('-C',$portableOldT013,'commit','-m','test: must block commit without local hooks') -HookProcess
        $commitText = [string]::Join([Environment]::NewLine,@($commitBlock.Output,$commitBlock.Error))
        if ($commitBlock.ExitCode -eq 0 -or $commitText -notmatch 'T-013 is a read-only recovery source') {
            throw ('PORTABLE_T013_COMMIT_NOT_BLOCKED:' + $commitText)
        }
        Invoke-Git $portableOldT013 @('reset','--quiet','HEAD','--','README.md') | Out-Null
        Invoke-Git $portableOldT013 @('checkout','--','README.md') | Out-Null

        $pushBlock = Invoke-NativeProcess $git @('-C',$portableOldT013,'push','origin','task/T-013-agent-orchestration-research') -HookProcess
        $pushText = [string]::Join([Environment]::NewLine,@($pushBlock.Output,$pushBlock.Error))
        if ($pushBlock.ExitCode -eq 0 -or $pushText -notmatch 'T-013 is a read-only recovery source') {
            throw ('PORTABLE_T013_PUSH_NOT_BLOCKED:' + $pushText)
        }
        $pushedTaskRefs = Invoke-Git $portableRemote @('for-each-ref','refs/heads/task/')
        if (-not [string]::IsNullOrWhiteSpace($pushedTaskRefs)) { throw 'PORTABLE_T013_PUSH_MODIFIED_REMOTE' }
        $null = $mainCommit
    }
    Case 'portable hook shims keep working after relocating repository directory' {
        $portableAdmin = Join-Path $scratch 'portable-admin'
        $movedAdmin = Join-Path $scratch 'portable-admin-relocated'
        $movedMain = Join-Path $movedAdmin '.worktrees/main'
        $movedOldT013 = Join-Path $movedAdmin '.worktrees/T-013'
        Move-Item -LiteralPath $portableAdmin -Destination $movedAdmin -ErrorAction Stop
        Invoke-Git $movedAdmin @('worktree','repair',$movedMain,$movedOldT013) | Out-Null

        $pwsh = (Get-Command pwsh -ErrorAction Stop).Source
        $movedInstaller = Join-Path $movedMain 'scripts/github/install-portable-hooks.ps1'
        $verifyMoved = Invoke-NativeProcess $pwsh @('-NoLogo','-NoProfile','-File',$movedInstaller,'-RepositoryRoot',$movedMain,'-VerifyOnly')
        if ($verifyMoved.ExitCode -ne 0) { throw ('PORTABLE_HOOK_VERIFY_AFTER_MOVE_FAILED:' + $verifyMoved.Output + $verifyMoved.Error) }

        $git = (Get-Command git -ErrorAction Stop).Source
        Write-Text (Join-Path $movedOldT013 'README.md') ('mutated after relocate' + [Environment]::NewLine)
        Invoke-Git $movedOldT013 @('add','README.md') | Out-Null
        $relocatedCommitBlock = Invoke-NativeProcess $git @('-C',$movedOldT013,'commit','-m','test: must block after relocate') -HookProcess
        $relocatedCommitText = [string]::Join([Environment]::NewLine,@($relocatedCommitBlock.Output,$relocatedCommitBlock.Error))
        if ($relocatedCommitBlock.ExitCode -eq 0 -or $relocatedCommitText -notmatch 'T-013 is a read-only recovery source') {
            throw ('PORTABLE_T013_RELOCATED_COMMIT_NOT_BLOCKED:' + $relocatedCommitText)
        }
        Invoke-Git $movedOldT013 @('reset','--quiet','HEAD','--','README.md') | Out-Null
        Invoke-Git $movedOldT013 @('checkout','--','README.md') | Out-Null
    }
    Case 'readOnlyRecoveryBranches config drives Commit and Publish guards for T-013 and custom entries' {
        $prodCfg = Get-Content -LiteralPath (Join-Path $repoRoot 'config/worktree-quarantine.json') -Raw | ConvertFrom-Json
        $t013Entry = @($prodCfg.readOnlyRecoveryBranches | Where-Object { $_.taskId -ceq 'T-013' -and $_.branchPrefix -ceq 'task/T-013' })
        if ($t013Entry.Count -ne 1) { throw 'PRODUCTION_QUARANTINE_READONLY_RECOVERY_T013_MISSING' }

        $customRecoveryConfig = Join-Path $scratch 'custom-recovery-config.json'
        $customCfgJson = @{
            schemaVersion = 1
            quarantines = @()
            readOnlyRecoveryBranches = @(
                @{
                    taskId = 'T-018'
                    branchPrefix = 'task/T-018'
                    reason = 'T-018 custom recovery branch with } | and "quoted text"'
                }
            )
        } | ConvertTo-Json -Depth 5
        [IO.File]::WriteAllText($customRecoveryConfig, $customCfgJson, $utf8)
        $pwshExe = (Get-Command pwsh -ErrorAction Stop).Source
        $customBlock = Invoke-NativeProcess $pwshExe @('-NoLogo','-NoProfile','-File',$scriptPath,'-Mode','Publish','-RepositoryRoot',$mainTree,'-QuarantineConfigPath',$customRecoveryConfig) -PreserveGitContext
        if ($customBlock.ExitCode -eq 0 -or -not $customBlock.Output.Contains('BLOCKED: T-018 custom recovery branch with } | and "quoted text" and cannot be published:')) {
            throw ('CUSTOM_READONLY_RECOVERY_BRANCH_NOT_BLOCKED:' + $customBlock.Output + $customBlock.Error)
        }

        $commitBlock = Invoke-NativeProcess $pwshExe @('-NoLogo','-NoProfile','-File',$scriptPath,'-Mode','Commit','-RepositoryRoot',$mainTree,'-QuarantineConfigPath',$customRecoveryConfig) -PreserveGitContext
        if ($commitBlock.ExitCode -eq 0 -or -not $commitBlock.Output.Contains('BLOCKED: T-018 custom recovery branch with } | and "quoted text"; commit through its recovery task:')) {
            throw ('CUSTOM_READONLY_RECOVERY_COMMIT_NOT_BLOCKED:' + $commitBlock.Output + $commitBlock.Error)
        }

        $mismatchConfig = Join-Path $scratch 'mismatch-recovery-config.json'
        $mismatchJson = @{
            schemaVersion = 1
            quarantines = @()
            readOnlyRecoveryBranches = @(
                @{
                    taskId = 'T-018'
                    branchPrefix = 'task/T-019'
                    reason = 'Mismatched prefix must fail validation'
                }
            )
        } | ConvertTo-Json -Depth 5
        [IO.File]::WriteAllText($mismatchConfig, $mismatchJson, $utf8)
        $mismatchErr = Invoke-NativeProcess $pwshExe @('-NoLogo','-NoProfile','-File',$scriptPath,'-Mode','Publish','-RepositoryRoot',$mainTree,'-QuarantineConfigPath',$mismatchConfig) -PreserveGitContext
        if ($mismatchErr.ExitCode -eq 0 -or ($mismatchErr.Output + $mismatchErr.Error) -notmatch 'WORKTREE_AUDIT_QUARANTINE_CONFIG_INVALID') {
            throw ('MISMATCHED_RECOVERY_PREFIX_NOT_REJECTED:' + $mismatchErr.Output + $mismatchErr.Error)
        }
        $refs = @('-PublishLocalRef','refs/heads/task/T-019','-PublishRemoteRef','refs/heads/task/T-018-recovery')
        $baseArgs = @('-NoLogo','-NoProfile','-File',$scriptPath,'-Mode','Publish','-RepositoryRoot',$mainTree,'-QuarantineConfigPath',$customRecoveryConfig)
        $target = Invoke-NativeProcess $pwshExe ($baseArgs + $refs) -PreserveGitContext
        if ($target.ExitCode -eq 0 -or -not $target.Output.Contains('and cannot be published: refs/heads/task/T-018-recovery')) {
            throw 'PUBLISH_TARGET_RECOVERY_RULE_NOT_ENFORCED'
        }
        [IO.File]::WriteAllText($customRecoveryConfig, '{"schemaVersion":1,"quarantines":[],"readOnlyRecoveryBranches":[]}', $utf8)
        $refs[3] = 'refs/heads/task/T-013-recovery'
        $canonical = Invoke-NativeProcess $pwshExe ($baseArgs + $refs) -PreserveGitContext
        if ($canonical.ExitCode -eq 0 -or -not $canonical.Output.Contains('and cannot be published: refs/heads/task/T-013-recovery')) {
            throw 'CANONICAL_PUBLISH_RECOVERY_RULE_NOT_ENFORCED'
        }
        [IO.File]::WriteAllText($customRecoveryConfig, '{"schemaVersion":1,"quarantines":[],"readOnlyRecoveryBranches":{} }', $utf8)
        $malformed = Invoke-NativeProcess $pwshExe ($baseArgs + $refs) -PreserveGitContext
        if ($malformed.ExitCode -eq 0 -or $malformed.Error -notmatch 'WORKTREE_AUDIT_QUARANTINE_CONFIG_INVALID') {
            throw 'MALFORMED_RECOVERY_CONFIG_NOT_REJECTED'
        }
    }
    Case 'non-bare linked worktree reporting core.bare=true is blocked' {
        try {
            Invoke-Git $registeredMainTree @('config','--worktree','core.bare','true') | Out-Null
            $bareBlock = Assert-AuditExit 1 'NON_BARE_CORE_BARE_TRUE'
            if ($bareBlock.Output -notmatch 'BLOCKED: non-bare worktree reports core\.bare=true: main') {
                throw ('NON_BARE_CORE_BARE_TRUE_MESSAGE_MISSING:' + $bareBlock.Output + $bareBlock.Error)
            }
        } finally {
            Invoke-Git $registeredMainTree @('config','--worktree','core.bare','false') | Out-Null
        }
    }
    Case 'task worktree with un-triaged KB inbox drafts is blocked in Publish mode while main stays allowed' {
        $excludeFile = Join-Path $admin 'info/exclude'
        $prevExclude = if ([IO.File]::Exists($excludeFile)) { [IO.File]::ReadAllText($excludeFile, $utf8) } else { '' }
        [IO.File]::WriteAllText($excludeFile, $prevExclude + "`ndata/`n", $utf8)
        $leftoverFile = Join-Path $mainTree 'leftover.txt'
        if ([IO.File]::Exists($leftoverFile)) { [IO.File]::Delete($leftoverFile) }
        $mainInbox = Join-Path $registeredMainTree 'data/knowledge/inbox'
        $taskInbox = Join-Path $mainTree 'data/knowledge/inbox'
        [IO.Directory]::CreateDirectory($mainInbox) | Out-Null
        [IO.Directory]::CreateDirectory($taskInbox) | Out-Null
        $mainDraft = Join-Path $mainInbox 'main-ok.json'
        $taskDraft = Join-Path $taskInbox 'task-pending.json'
        [IO.File]::WriteAllText($mainDraft, '{"id":"main-ok"}' + "`n", $utf8)
        try {
            $mainOk = Invoke-Audit -Mode 'Publish' -RepositoryRoot $mainTree
            if ($mainOk.ExitCode -ne 0) { throw ('MAIN_INBOX_DOES_NOT_BLOCK: expected exit 0, got ' + $mainOk.ExitCode + '; ' + $mainOk.Output + $mainOk.Error) }
            [IO.File]::WriteAllText($taskDraft, '{"id":"task-pending"}' + "`n", $utf8)
            $taskBlocked = Invoke-Audit -Mode 'Publish' -RepositoryRoot $mainTree
            if ($taskBlocked.ExitCode -eq 0 -or $taskBlocked.Output -notmatch 'BLOCKED: task worktree has un-triaged KB inbox drafts') {
                throw ('TASK_INBOX_BLOCK_MESSAGE_MISSING:' + $taskBlocked.Output + $taskBlocked.Error)
            }
        } finally {
            if ([IO.File]::Exists($mainDraft)) { [IO.File]::Delete($mainDraft) }
            if ([IO.File]::Exists($taskDraft)) { [IO.File]::Delete($taskDraft) }
            [IO.File]::WriteAllText($excludeFile, $prevExclude, $utf8)
        }
    }

    Case 'T-575 blocks assume-unchanged and skip-worktree index flags' {
        $probeFile = Join-Path $mainTree 'tracked.txt'
        if (-not [IO.File]::Exists($probeFile)) {
            $probeFile = @(Get-ChildItem -LiteralPath $mainTree -File | Select-Object -First 1 -ExpandProperty FullName)[0]
        }
        $relName = [IO.Path]::GetRelativePath($mainTree, $probeFile).Replace('\', '/')
        try {
            Invoke-Git $mainTree @('update-index', '--skip-worktree', '--', $relName) | Out-Null # reason: testing Git skip-worktree flag
            $blockedSkip = Invoke-Audit -Mode 'Audit' -RepositoryRoot $mainTree
            if ($blockedSkip.ExitCode -eq 0 -or $blockedSkip.Output -notmatch 'INDEX_FLAG_HIDDEN_CHANGES') {
                throw ('SKIP_WORKTREE_NOT_BLOCKED:' + $blockedSkip.Output + $blockedSkip.Error)
            }
            Invoke-Git $mainTree @('update-index', '--no-skip-worktree', '--', $relName) | Out-Null # reason: clearing Git skip-worktree flag
            Invoke-Git $mainTree @('update-index', '--assume-unchanged', '--', $relName) | Out-Null
            $blockedAssume = Invoke-Audit -Mode 'Audit' -RepositoryRoot $mainTree
            if ($blockedAssume.ExitCode -eq 0 -or $blockedAssume.Output -notmatch 'INDEX_FLAG_HIDDEN_CHANGES') {
                throw ('ASSUME_UNCHANGED_NOT_BLOCKED:' + $blockedAssume.Output + $blockedAssume.Error)
            }
            Invoke-Git $mainTree @('update-index', '--skip-worktree', '--', $relName) | Out-Null # reason: testing combined Git flags
            $blockedBoth = Invoke-Audit -Mode 'Audit' -RepositoryRoot $mainTree
            if ($blockedBoth.ExitCode -eq 0 -or $blockedBoth.Output -notmatch 'INDEX_FLAG_HIDDEN_CHANGES') {
                throw ('COMBINED_INDEX_FLAGS_NOT_BLOCKED:' + $blockedBoth.Output + $blockedBoth.Error)
            }
        } finally {
            Invoke-Git $mainTree @('update-index', '--no-skip-worktree', '--', $relName) | Out-Null # reason: clearing Git skip-worktree flag
            Invoke-Git $mainTree @('update-index', '--no-assume-unchanged', '--', $relName) | Out-Null
        }
    }

    if ($passed -ne 37) { throw ('TASK_WORKTREE_REGRESSION_COUNT_MISMATCH: expected 37, got ' + $passed) }
    Write-Output ('TASK-WORKTREE-REGRESSIONS: ' + $passed + ' passed, 0 failed')
}
finally {
    if ($fixtureOwned) { Remove-GitFixtureTempDirectory $scratch }
}
