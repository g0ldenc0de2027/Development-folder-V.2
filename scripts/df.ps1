#Requires -Version 7.6
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$cliArgs = @($args)
$utf8 = [Text.UTF8Encoding]::new($false, $true)
$cliVersion = '1.0.0-v3.22'
$dfCommandNames = @('help', 'version', 'doctor', 'task', 'kb', 'gate', 'spec', 'pr', 'viewer', 'mcp', 'agents', 'new', 'handover', 'backup', 'deps', 'profile', 'template', 'orch', 'design', 'desk', 'ask', 'approve')

function Fail([string]$Code) {
    throw $Code
}

function Get-DfTaskCardStatus {
    param([Parameter(Mandatory)][string]$RawText)
    # Ignore code fences so Markdown examples inside cards cannot shadow the real status field.
    $fence = ''
    $afterHeading = $false
    $reader = [IO.StringReader]::new($RawText)
    try {
        while ($null -ne ($line = $reader.ReadLine())) {
            if ($line -cmatch '^ {0,3}(`{3,}|~{3,})(.*)$') {
                if (-not $fence) {
                    $fence = $Matches[1]
                    $afterHeading = $false
                } elseif ($Matches[1].StartsWith($fence, [StringComparison]::Ordinal) -and -not $Matches[2].Trim()) {
                    $fence = ''
                }
                continue
            }
            if ($fence) { continue }

            if ($line -match '^(?:[-*][ \t]+)?\*{0,2}Статус[ \t]*:\*{0,2}[ \t]*(?:\*\*|`)?([a-z0-9_-]+)') {
                return $Matches[1].ToLowerInvariant()
            }
            if ($afterHeading) {
                if (-not $line.Trim()) { continue }
                if ($line -match '^([a-z0-9_-]+)') { return $Matches[1].ToLowerInvariant() }
            }
            $afterHeading = $line -match '^##[ \t]*Статус[ \t]*$'
        }
    } finally {
        $reader.Dispose()
    }
    return 'unknown'
}

function Get-DfTaskListItem {
    param([Collections.IDictionary]$Entry, $GitStatus)

    $state = if ($Entry.bare) { 'bare' }
        elseif ($null -eq $GitStatus) { 'missing' }
        elseif ($GitStatus.ExitCode -ne 0) { 'unknown' }
        elseif ([string]::IsNullOrWhiteSpace($GitStatus.StdOut)) { 'clean' }
        else { 'dirty' }
    return [pscustomobject][ordered]@{
        path          = $Entry.path
        branch        = $Entry.branch
        head          = $Entry.head
        bare          = $Entry.bare
        # Keep the historical Boolean for bare; it is not a successful status check.
        clean         = $state -in @('clean', 'bare')
        state         = $state
        statusChecked = $state -in @('clean', 'dirty')
    }
}

function Get-DfLongPathDiagnostics {
    param([Parameter(Mandatory)][string]$ProjectRoot)
    $osEnabled = $true
    if ($IsWindows) {
        try {
            $regVal = Get-ItemPropertyValue -Path 'HKLM:\SYSTEM\CurrentControlSet\Control\FileSystem' -Name 'LongPathsEnabled' -ErrorAction Stop
            $osEnabled = ([int]$regVal -eq 1)
        } catch {
            $osEnabled = $false
        }
    }
    $gitRes = Invoke-CleanGit -WorkingDirectory $ProjectRoot -Arguments @('config', '--get', '--bool', 'core.longpaths')
    $gitEnabled = ($gitRes.ExitCode -eq 0 -and $gitRes.StdOut.Trim() -ceq 'true')
    $ok = ($osEnabled -and $gitEnabled)
    return [ordered]@{
        pass                    = $true
        status                  = if ($ok) { 'enabled' } else { 'warn' }
        windowsLongPathsEnabled = $osEnabled
        gitCoreLongpaths        = $gitEnabled
        remediation             = if ($ok) { $null } else { 'Enable HKLM:\SYSTEM\CurrentControlSet\Control\FileSystem\LongPathsEnabled=1 and run: git config --global core.longpaths true' }
    }
}

function Invoke-CleanGit {
    param(
        [Parameter(Mandatory)][string]$WorkingDirectory,
        [Parameter(Mandatory)][string[]]$Arguments
    )

    $gitCmd = Get-Command git -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($null -eq $gitCmd) { Fail 'DF_GIT_UNAVAILABLE' }

    $psi = [Diagnostics.ProcessStartInfo]::new()
    $psi.FileName = $gitCmd.Source
    $psi.UseShellExecute = $false
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.StandardOutputEncoding = $utf8
    $psi.StandardErrorEncoding = $utf8

    foreach ($name in @($psi.Environment.Keys)) {
        if ($name.StartsWith('GIT_', [StringComparison]::OrdinalIgnoreCase)) {
            $null = $psi.Environment.Remove($name)
        }
    }
    $psi.Environment['GCM_INTERACTIVE'] = 'never'
    $psi.Environment['LC_ALL'] = 'C'

    foreach ($arg in (@('--no-pager', '--no-optional-locks', '-C', $WorkingDirectory) + $Arguments)) {
        $psi.ArgumentList.Add($arg)
    }

    $process = [Diagnostics.Process]::Start($psi)
    $cancel = [Threading.CancellationTokenSource]::new()
    try {
        $stdoutTask = $process.StandardOutput.ReadToEndAsync($cancel.Token)
        $stderrTask = $process.StandardError.ReadToEndAsync($cancel.Token)
        if (-not $process.WaitForExit(30000)) {
            try { if (-not $process.HasExited) { $process.Kill($true) } } catch {}
            Fail 'DF_GIT_TIMEOUT'
        }
        if (-not [Threading.Tasks.Task]::WaitAll([Threading.Tasks.Task[]]@($stdoutTask, $stderrTask), 2000)) {
            Fail 'DF_GIT_OUTPUT_TIMEOUT'
        }
        return [pscustomobject]@{
            ExitCode = $process.ExitCode
            StdOut   = $stdoutTask.GetAwaiter().GetResult()
            StdErr   = $stderrTask.GetAwaiter().GetResult()
        }
    } finally {
        $cancel.Cancel()
        $cancel.Dispose()
        $process.Dispose()
    }
}

function Invoke-PwshScript {
    param(
        [Parameter(Mandatory)][string]$ScriptPath,
        [string[]]$ScriptArgs = @(),
        [string]$WorkingDirectory,
        [string]$Stage
    )

    $pwshExe = (Get-Process -Id $PID).Path
    $psi = [Diagnostics.ProcessStartInfo]::new()
    $psi.FileName = $pwshExe
    $psi.UseShellExecute = $false
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.StandardOutputEncoding = $utf8
    $psi.StandardErrorEncoding = $utf8
    if (-not [string]::IsNullOrWhiteSpace($WorkingDirectory)) {
        $psi.WorkingDirectory = $WorkingDirectory
    }
    foreach ($name in @($psi.Environment.Keys)) {
        if ($name.StartsWith('GIT_', [StringComparison]::OrdinalIgnoreCase)) {
            $null = $psi.Environment.Remove($name)
        }
    }
    $psi.Environment['GCM_INTERACTIVE'] = 'never'

    foreach ($arg in (@('-NoLogo', '-NoProfile', '-NonInteractive', '-File', $ScriptPath) + $ScriptArgs)) {
        $psi.ArgumentList.Add($arg)
    }

    $process = [Diagnostics.Process]::Start($psi)
    $cancel = [Threading.CancellationTokenSource]::new()
    try {
        $stdoutTask = $process.StandardOutput.ReadToEndAsync($cancel.Token)
        $stderrTask = $process.StandardError.ReadToEndAsync($cancel.Token)
        if (-not $process.WaitForExit(180000)) {
            try { if (-not $process.HasExited) { $process.Kill($true) } } catch {}
            $timeout = [TimeoutException]::new('DF_SUBPROCESS_TIMEOUT')
            $scriptName = [IO.Path]::GetFileName($ScriptPath)
            $timeout.Data['stage'] = if ($Stage) { $Stage } else { [IO.Path]::GetFileNameWithoutExtension($scriptName) }
            $timeout.Data['command'] = "pwsh -NoLogo -NoProfile -NonInteractive -File $scriptName"
            throw $timeout
        }
        if (-not [Threading.Tasks.Task]::WaitAll([Threading.Tasks.Task[]]@($stdoutTask, $stderrTask), 2000)) {
            Fail 'DF_SUBPROCESS_OUTPUT_TIMEOUT'
        }
        return [pscustomobject]@{
            ExitCode = $process.ExitCode
            StdOut   = $stdoutTask.GetAwaiter().GetResult()
            StdErr   = $stderrTask.GetAwaiter().GetResult()
        }
    } finally {
        $cancel.Cancel()
        $cancel.Dispose()
        $process.Dispose()
    }
}

function Invoke-NodeJsonScript {
    param(
        [Parameter(Mandatory)][string]$ScriptPath,
        [string[]]$ScriptArgs = @(),
        [string]$WorkingDirectory
    )

    $nodeCmd = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($null -eq $nodeCmd) { Fail 'DF_NODE_UNAVAILABLE' }

    $psi = [Diagnostics.ProcessStartInfo]::new()
    $psi.FileName = $nodeCmd.Source
    $psi.UseShellExecute = $false
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.StandardOutputEncoding = $utf8
    $psi.StandardErrorEncoding = $utf8
    if (-not [string]::IsNullOrWhiteSpace($WorkingDirectory)) {
        $psi.WorkingDirectory = $WorkingDirectory
    }
    foreach ($name in @($psi.Environment.Keys)) {
        if ($name.StartsWith('GIT_', [StringComparison]::OrdinalIgnoreCase)) {
            $null = $psi.Environment.Remove($name)
        }
    }
    $psi.Environment['GCM_INTERACTIVE'] = 'never'

    foreach ($arg in (@('--disable-warning=ExperimentalWarning', $ScriptPath) + $ScriptArgs)) {
        $psi.ArgumentList.Add($arg)
    }

    $process = [Diagnostics.Process]::Start($psi)
    $cancel = [Threading.CancellationTokenSource]::new()
    try {
        $stdoutTask = $process.StandardOutput.ReadToEndAsync($cancel.Token)
        $stderrTask = $process.StandardError.ReadToEndAsync($cancel.Token)
        if (-not $process.WaitForExit(120000)) {
            try { if (-not $process.HasExited) { $process.Kill($true) } } catch {}
            Fail 'DF_NODE_SCRIPT_TIMEOUT'
        }
        if (-not [Threading.Tasks.Task]::WaitAll([Threading.Tasks.Task[]]@($stdoutTask, $stderrTask), 2000)) {
            Fail 'DF_NODE_SCRIPT_OUTPUT_TIMEOUT'
        }
        return [pscustomobject]@{
            ExitCode = $process.ExitCode
            StdOut   = $stdoutTask.GetAwaiter().GetResult()
            StdErr   = $stderrTask.GetAwaiter().GetResult()
        }
    } finally {
        $cancel.Cancel()
        $cancel.Dispose()
        $process.Dispose()
    }
}

function Parse-CliTokens {
    param(
        [AllowNull()][AllowEmptyCollection()][string[]]$Tokens = @(),
        [string[]]$SwitchFlags = @(),
        [string[]]$ValueFlags = @()
    )

    $tokenList = [Collections.Generic.List[string]]::new()
    if ($null -ne $Tokens) {
        foreach ($item in $Tokens) {
            if ($null -ne $item) { [void]$tokenList.Add([string]$item) }
        }
    }
    $values = [ordered]@{}
    $switches = [ordered]@{}
    $positionals = [Collections.Generic.List[string]]::new()
    for ($i = 0; $i -lt $tokenList.Count; $i++) {
        $tok = $tokenList[$i]
        if ($tok -is [string] -and $tok.StartsWith('-', [StringComparison]::Ordinal)) {
            $norm = $tok.TrimStart('-')
            $matchedSwitch = $SwitchFlags | Where-Object { $_ -ieq $norm } | Select-Object -First 1
            if ($matchedSwitch) {
                $switches[$matchedSwitch] = $true
                continue
            }
            $matchedValue = $ValueFlags | Where-Object { $_ -ieq $norm } | Select-Object -First 1
            if ($matchedValue) {
                if (($i + 1) -ge $tokenList.Count) { Fail "DF_MISSING_OPTION_VALUE:$matchedValue" }
                if ([string]::IsNullOrWhiteSpace([string]$tokenList[$i + 1])) { Fail "DF_EMPTY_OPTION_VALUE:$matchedValue" }
                $values[$matchedValue] = $tokenList[$i + 1]
                $i++
                continue
            }
            Fail "DF_UNKNOWN_OPTION:$tok"
        }
        $positionals.Add($tok)
    }
    return [pscustomobject]@{
        Positionals = @($positionals)
        Values      = $values
        Switches    = $switches
    }
}

function Get-DepsProjectRoot([Collections.IDictionary]$Values) {
    if (-not $Values.Contains('ProjectRoot')) {
        return (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
    }
    $value = [string]$Values['ProjectRoot']
    # PowerShell location can differ from the process directory. Anchor the
    # argument without reading it; DepsAudit still validates the local path.
    if ($PWD.Provider.Name -ceq 'FileSystem' -and -not [string]::IsNullOrWhiteSpace($value) -and
        -not [IO.Path]::IsPathRooted($value) -and -not $value.Contains(':')) {
        return [IO.Path]::Combine($PWD.ProviderPath, $value)
    }
    return $value
}

function Resolve-ProjectContext([string]$ExplicitRoot) {
    $candidate = if ([string]::IsNullOrWhiteSpace($ExplicitRoot)) {
        (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
    } else {
        if (-not (Test-Path -LiteralPath $ExplicitRoot -PathType Container)) { Fail 'DF_PROJECT_ROOT_MISSING' }
        (Resolve-Path -LiteralPath $ExplicitRoot).Path
    }
    $commonRes = Invoke-CleanGit -WorkingDirectory $candidate -Arguments @('rev-parse', '--path-format=absolute', '--git-common-dir')
    $commonDir = if ($commonRes.ExitCode -eq 0) {
        [IO.Path]::GetFullPath($commonRes.StdOut.Trim())
    } else { $null }
    $adminRoot = if ($null -ne $commonDir -and [IO.Path]::GetFileName($commonDir) -ceq '.git') {
        Split-Path -Parent $commonDir
    } else { $null }
    $isBareAdmin = $false
    if ([IO.Directory]::Exists((Join-Path $candidate '.worktrees')) -and -not [IO.Directory]::Exists((Join-Path $candidate 'tasks'))) {
        $bareRes = Invoke-CleanGit -WorkingDirectory $candidate -Arguments @('rev-parse', '--is-bare-repository')
        $isBareAdmin = ($bareRes.ExitCode -eq 0 -and $bareRes.StdOut.Trim() -ceq 'true') -or [IO.File]::Exists((Join-Path $candidate '00-ОТКРОЙТЕ-РАБОЧЕЕ-ДЕРЕВО.md'))
    }

    return [pscustomobject]@{
        ProjectRoot     = $candidate
        CommonDir       = $commonDir
        AdminRoot       = $adminRoot
        IsBareAdminRoot = $isBareAdmin
        ScriptsRoot     = (Join-Path $PSScriptRoot '')
    }
}

function Assert-NotBareAdminRoot($Context) {
    if ($null -ne $Context -and $Context.PSObject.Properties['IsBareAdminRoot'] -and $Context.IsBareAdminRoot) {
        Fail 'DF_ADMIN_ROOT_NOT_WORKTREE:Bare Git admin root is not a linked worktree; cd into .worktrees/main or .worktrees/T-NNN'
    }
}

function Read-JsonIfExists([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { return $null }
    [IO.File]::ReadAllText($Path, $utf8) | ConvertFrom-Json
}

function Write-Utf8Stdout {
    param([Parameter(Mandatory)][string]$Text)
    $bytes = $utf8.GetBytes($Text)
    $outStream = [Console]::OpenStandardOutput()
    $outStream.Write($bytes, 0, $bytes.Length)
    $outStream.Flush()
}

function Write-OutputResult {
    param(
        [Parameter(Mandatory)]$Data,
        [bool]$AsJson = $false,
        [scriptblock]$HumanFormatter = $null,
        [int]$JsonDepth = 12
    )
    if ($AsJson) {
        $json = ($Data | ConvertTo-Json -Depth $JsonDepth) -replace "`r`n", "`n"
        Write-Utf8Stdout ($json.TrimEnd() + "`n")
    } elseif ($null -ne $HumanFormatter) {
        & $HumanFormatter $Data
    } else {
        $Data | Format-List
    }
}

function Assert-SafeGitRef {
    param(
        [AllowEmptyString()][string]$RefValue,
        [string]$ErrorCode = 'DF_INVALID_GIT_REF'
    )
    if ([string]::IsNullOrWhiteSpace($RefValue) -or
        $RefValue.StartsWith('-', [StringComparison]::Ordinal) -or
        $RefValue -match '[\s\x00-\x1f\x7f]' -or
        $RefValue.Contains('..')) {
        Fail "${ErrorCode}:$RefValue"
    }
    return $RefValue
}

function Read-DfQuarantineConfig {
    param([string]$Path)

    try {
        $json = [IO.File]::ReadAllText($Path, $utf8)
        $options = [System.Text.Json.JsonDocumentOptions]::new()
        $options.AllowDuplicateProperties = $false
        [System.Text.Json.JsonDocument]::Parse($json, $options).Dispose()
        $config = $json | ConvertFrom-Json -AsHashtable -NoEnumerate
        if ($config -isnot [Collections.IDictionary] -or
            ($config['schemaVersion'] -isnot [int] -and $config['schemaVersion'] -isnot [long]) -or
            $config['schemaVersion'] -ne 1 -or $config['quarantines'] -isnot [array] -or
            ($config.Contains('readOnlyRecoveryBranches') -and $config['readOnlyRecoveryBranches'] -isnot [array])) {
            throw 'Invalid quarantine policy'
        }
        return $config
    } catch {
        Fail 'DF_GC_QUARANTINE_CONFIG_INVALID'
    }
}

function Get-DfQuarantinedBranches {
    param([string]$ProjectRoot)

    $defaultPath = Join-Path $PSScriptRoot '../config/worktree-quarantine.json'
    $projectPath = Join-Path $ProjectRoot 'config/worktree-quarantine.json'
    $usingProjectPolicy = Test-Path -LiteralPath $projectPath -ErrorAction Stop
    $config = if ($usingProjectPolicy) {
        Read-DfQuarantineConfig -Path $projectPath
    } else {
        Read-DfQuarantineConfig -Path $defaultPath
    }
    $recovery = $config['readOnlyRecoveryBranches']
    if ($usingProjectPolicy -and -not $config.Contains('readOnlyRecoveryBranches')) {
        # Schema 1 project policies can predate the recovery list.
        $recovery = (Read-DfQuarantineConfig -Path $defaultPath)['readOnlyRecoveryBranches']
    }
    if ($recovery -isnot [array]) { Fail 'DF_GC_QUARANTINE_CONFIG_INVALID' }

    $branches = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    foreach ($entry in $config['quarantines']) {
        if ($entry -isnot [Collections.IDictionary] -or $entry['branch'] -isnot [string] -or
            $entry['branch'] -cnotmatch '\Atask/T-[0-9]{3,}(?:-[a-z0-9]+)*\z' -or -not $branches.Add($entry['branch'])) {
            Fail 'DF_GC_QUARANTINE_CONFIG_INVALID'
        }
    }

    $prefixes = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    foreach ($entry in $recovery) {
        if ($entry -isnot [Collections.IDictionary] -or $entry['taskId'] -isnot [string] -or
            $entry['taskId'] -cnotmatch '\AT-[0-9]{3,}\z' -or $entry['branchPrefix'] -isnot [string] -or
            $entry['branchPrefix'] -cne "task/$($entry['taskId'])" -or $entry['reason'] -isnot [string] -or
            [string]::IsNullOrWhiteSpace($entry['reason']) -or -not $prefixes.Add($entry['branchPrefix'])) {
            Fail 'DF_GC_QUARANTINE_CONFIG_INVALID'
        }
    }
    return @{ Branches = $branches; RecoveryPrefixes = $prefixes }
}

function Write-DoctorReport {
    param($Report, [bool]$AsJson)

    $jsonDepth = 12
    if ($Report.status -ceq 'timeout') {
        $jsonDepth = 100
        $WarningPreference = 'SilentlyContinue'
    }
    Write-OutputResult -Data $Report -AsJson $AsJson -JsonDepth $jsonDepth -HumanFormatter {
        param($data)
        Write-Output ("df doctor ({0}) — {1}" -f $data.mode, $data.status.ToUpperInvariant())
        foreach ($key in $data.checks.Keys) {
            $check = $data.checks[$key]
            $mark = if ($key -ceq 'templateFeedback' -and $check['mode'] -ceq 'error') { 'ERROR' }
                elseif (-not $check.pass) { 'FAIL' }
                elseif ($key -ceq 'longPaths' -and $check['status'] -ceq 'warn') { 'WARN' }
                elseif ([object]::Equals($key, 'baseSync') -and [object]::Equals($data.mode, 'deep') -and
                    $check -is [Collections.IDictionary] -and [object]::Equals($check.pass, $true) -and
                    [object]::Equals($check['checked'], $false) -and
                    [object]::Equals($check['status'], 'no_remote_main')) { 'SKIP' }
                else { 'PASS' }
            Write-Output ("  [{0}] {1}" -f $mark, $key)
        }
        if ($data.status -ceq 'timeout') {
            Write-Output ("  [TIMEOUT] {0} ({1})" -f $data.stage, $data.command)
        }
    }
}

function Get-GitBaseSyncStatus {
    param(
        [Parameter(Mandatory)][string]$RepositoryRoot,
        [switch]$Fetch
    )
    $fetchAttempted = [bool]$Fetch
    $fetchExitCode = $null
    $fetchError = $null
    if ($Fetch) {
        $fetchRes = Invoke-CleanGit -WorkingDirectory $RepositoryRoot -Arguments @('fetch', 'origin', 'main')
        $fetchExitCode = $fetchRes.ExitCode
        if ($fetchExitCode -ne 0) {
            $fetchError = if (-not [string]::IsNullOrWhiteSpace($fetchRes.StdErr)) { $fetchRes.StdErr.Trim() } else { "git fetch exited with $fetchExitCode" }
            return [ordered]@{
                checked        = $false
                status         = 'fetch_failed'
                isSynced       = $false
                fetchAttempted = $true
                fetchExitCode  = $fetchExitCode
                fetchError     = $fetchError
                behindCount    = 0
                aheadCount     = 0
                headSha        = $null
                originMainSha  = $null
                mergeBaseSha   = $null
            }
        }
    }
    $headRes = Invoke-CleanGit -WorkingDirectory $RepositoryRoot -Arguments @('rev-parse', '--verify', 'HEAD')
    $origRes = Invoke-CleanGit -WorkingDirectory $RepositoryRoot -Arguments @('rev-parse', '--verify', '--quiet', 'origin/main')
    $headSha = if ($headRes.ExitCode -eq 0) { $headRes.StdOut.Trim() } else { $null }
    if ($headRes.ExitCode -ne 0 -or $origRes.ExitCode -ne 0) {
        return [ordered]@{
            checked        = $false
            status         = 'no_remote_main'
            isSynced       = $false
            fetchAttempted = $fetchAttempted
            fetchExitCode  = $fetchExitCode
            fetchError     = $fetchError
            behindCount    = 0
            aheadCount     = 0
            headSha        = $headSha
            originMainSha  = $null
            mergeBaseSha   = $null
        }
    }
    $originMainSha = $origRes.StdOut.Trim()
    $mbRes = Invoke-CleanGit -WorkingDirectory $RepositoryRoot -Arguments @('merge-base', $headSha, $originMainSha)
    $mbSha = if ($mbRes.ExitCode -eq 0) { $mbRes.StdOut.Trim() } else { $null }
    $ancRes = Invoke-CleanGit -WorkingDirectory $RepositoryRoot -Arguments @('merge-base', '--is-ancestor', $originMainSha, $headSha)
    $isSynced = ($ancRes.ExitCode -eq 0)
    $behindCount = 0
    $aheadCount = 0
    if (-not [string]::IsNullOrWhiteSpace($mbSha)) {
        $bRes = Invoke-CleanGit -WorkingDirectory $RepositoryRoot -Arguments @('rev-list', '--count', "$mbSha..$originMainSha")
        if ($bRes.ExitCode -eq 0) { $behindCount = [int]$bRes.StdOut.Trim() }
        $aRes = Invoke-CleanGit -WorkingDirectory $RepositoryRoot -Arguments @('rev-list', '--count', "$mbSha..$headSha")
        if ($aRes.ExitCode -eq 0) { $aheadCount = [int]$aRes.StdOut.Trim() }
    }
    return [ordered]@{
        checked        = $true
        status         = if ($isSynced) { 'synced' } else { 'behind_origin_main' }
        isSynced       = $isSynced
        fetchAttempted = $fetchAttempted
        fetchExitCode  = $fetchExitCode
        fetchError     = $fetchError
        behindCount    = $behindCount
        aheadCount     = $aheadCount
        headSha        = $headSha
        originMainSha  = $originMainSha
        mergeBaseSha   = $mbSha
    }
}

$command = if ($cliArgs.Count -gt 0) { [string]$cliArgs[0] } else { 'help' }
$rest = @(if ($cliArgs.Count -gt 1) { $cliArgs[1..($cliArgs.Count - 1)] })
$commandKey = $command.Trim().ToLowerInvariant()

switch ($commandKey) {
    'help' {
        $parsed = Parse-CliTokens -Tokens $rest -SwitchFlags @('Json')
        if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
        $catalog = [ordered]@{
            cliVersion = $cliVersion
            commands   = @(
                [ordered]@{ name = 'help'; summary = 'Show available df commands and options (-Json)' },
                [ordered]@{ name = 'version'; summary = 'Show df CLI, runtime, and repository metadata (-ProjectRoot, -Json)' },
                [ordered]@{ name = 'doctor'; summary = 'Run runtime, worktree audit, KB, deep Studio, or release-readiness diagnostics (-Deep, -Release, -ProjectRoot, -Json)' },
                [ordered]@{ name = 'task'; summary = 'Manage linked task worktrees, task index, and agent TaskPackets (new, list, scope, audit, sync, gc, packet, index)' },
                [ordered]@{ name = 'kb'; summary = 'Manage local KB & Dual-KB 2.0 (check, search, get, context, doctor, index, recall, graph, reflect, accept, capture, promote, inbox, capabilities, ingest)' },
                [ordered]@{ name = 'gate'; summary = 'Run quick CLI/KB verification (-Quick), push-size guard (-PushSize), full quality gate (-Full), or SDD/Intake/Contract/AI checks (-Spec, -SpecConverge, -Intake, -Contract, -Lifecycle, -Oracle, -AgenticSbom, -Capabilities, -HighTrust, -Strict)' },
                [ordered]@{ name = 'spec'; summary = 'Run SDD specification linting, convergence checks, context budget packs, or Gherkin test scaffolding (lint, converge, scaffold-tests, context-pack)' },
                [ordered]@{ name = 'pr'; summary = 'Inspect GitHub PR status, verify account/repo merge safeguards, or run preflight checks (status, preflight, safeguards)' },
                [ordered]@{ name = 'viewer'; summary = 'Start local project-viewer or sync history and CI telemetry (start, sync)' },
                [ordered]@{ name = 'mcp'; summary = 'Start df-mcp stdio Control Plane server, emit IDE config manifest, or run live stdio smoke test (start, manifest, smoke)' },
                [ordered]@{ name = 'agents'; summary = 'Sync thin AI adapter entrypoints from AGENTS.md and policy-lock (sync)' },
                [ordered]@{ name = 'new'; summary = 'Scaffold an isolated polyglot product repository with profiles, CI, Day-1 schedule/budget plan, and mise (-ListProfiles, -RiskProfile, -ClientContour, -DryRun)' },
                [ordered]@{ name = 'handover'; summary = 'Export or clean-room verify a sanitized client handover archive, UAT, release notes, RETIRED checklist, claims guard, and SHA-256 manifest (-OutDir, -DeliveryMode, -ClientContour, -IncludeUat, -IncludeReleaseNotes, -IncludeRetiredChecklist, -CleanRoomVerify, -VerifyArchive, -VerifyClaims, -CommitSha, -TrackedOnly, -DryRun, -Json)' },
                [ordered]@{ name = 'backup'; summary = 'Create, verify, restore, or restore-drill SHA-256 attested Studio Control Plane backups (run, verify, restore, drill, keygen, sign, verify-sig)' },
                [ordered]@{ name = 'deps'; summary = 'Audit dependency quarantine, lockfiles, and pinning or generate CycloneDX 1.5 SBOM across stack profiles (audit, sbom)' },
                [ordered]@{ name = 'profile'; summary = 'Manage multi-client Git identity and NDA profile vault (list, add, show, apply, remove)' },
                [ordered]@{ name = 'template'; summary = 'Track, upgrade, rollback, and deliver upstream template improvements between workspaces and the canonical template (clone, stamp, diff, capture, push, export, check-updates, upgrade, rollback, inbox)' },
                [ordered]@{ name = 'orch'; summary = 'Manage ARBITER multi-agent SQLite WAL ledger, telemetry stats, hash-chain audit, and crash recovery (init, status, events, verify-chain, stats, reconcile, lease-info)' },
                [ordered]@{ name = 'design'; summary = 'Run DF Design Engine v2.0 (tokens check/build/targets, synthesize 3 G4 concepts, audit DS-SLOP + SARIF, themes 18 schemes, catalog BM25 search)' },
                [ordered]@{ name = 'desk'; summary = 'Manage DF Studio Desk file-first threads, AI roster, Dual-KB recall, Exchange bridge, approvals, git export, and 90d TTL purge (init, roster, new, list, read, ask, dispatch, collect, synthesize, approve, export, purge, status)' },
                [ordered]@{ name = 'ask'; summary = 'Record an operator question or message in a Studio Desk thread (read-only question default without worktree/permit)' },
                [ordered]@{ name = 'approve'; summary = 'Record an idempotent operator gate decision (DISPATCH, G4_SPEC, G7_MERGE, G9_RELEASE, G10_UAT, POLICY_ADMIN, KILL_SWITCH)' }
            )
        }
        Write-OutputResult -Data $catalog -AsJson ([bool]$parsed.Switches['Json']) -HumanFormatter {
            param($d)
            Write-Output "df ($($d.cliVersion)) — Personal Software Studio CLI"
            foreach ($c in $d.commands) {
                Write-Output ("  {0,-10} {1}" -f $c.name, $c.summary)
            }
        }
        break
    }

    'version' {
        $parsed = Parse-CliTokens -Tokens $rest -SwitchFlags @('Json') -ValueFlags @('ProjectRoot')
        if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
        $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
        $runtimeCfg = Read-JsonIfExists (Join-Path $ctx.ProjectRoot 'config/runtime-support.json')
        $repoCfg = Read-JsonIfExists (Join-Path $ctx.ProjectRoot 'config/github/repository.json')
        $headRes = Invoke-CleanGit -WorkingDirectory $ctx.ProjectRoot -Arguments @('rev-parse', 'HEAD')
        $branchRes = Invoke-CleanGit -WorkingDirectory $ctx.ProjectRoot -Arguments @('symbolic-ref', '--quiet', '--short', 'HEAD')
        $payload = [ordered]@{
            cliVersion = $cliVersion
            powerShell = $PSVersionTable.PSVersion.ToString()
            minPs      = if ($runtimeCfg) { [string]$runtimeCfg.powerShell.minimumVersion } else { $null }
            repository = if ($repoCfg) { [string]$repoCfg.repository } else { $null }
            headSha    = if ($headRes.ExitCode -eq 0) { $headRes.StdOut.Trim() } else { $null }
            branch     = if ($branchRes.ExitCode -eq 0) { $branchRes.StdOut.Trim() } else { $null }
        }
        Write-OutputResult -Data $payload -AsJson ([bool]$parsed.Switches['Json'])
        break
    }

    'doctor' {
        $parsed = Parse-CliTokens -Tokens $rest -SwitchFlags @('Json', 'Deep', 'Release') -ValueFlags @('ProjectRoot')
        if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
        $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
        Assert-NotBareAdminRoot $ctx
        $release = [bool]$parsed.Switches['Release']
        $deep = [bool]$parsed.Switches['Deep'] -or $release
        $checks = [ordered]@{}
        $allOk = $true

        $mode = if ($release) { 'release' } elseif ($deep) { 'deep' } else { 'standard' }
        try {
            $rt = Invoke-PwshScript -Stage 'runtime' -ScriptPath (Join-Path $PSScriptRoot 'verify-runtime.ps1') -ScriptArgs @('-Quiet') -WorkingDirectory $ctx.ProjectRoot
            $checks.runtime = [ordered]@{ pass = ($rt.ExitCode -eq 0); exitCode = $rt.ExitCode }
            if ($rt.ExitCode -ne 0) { $allOk = $false }

            $wtAudit = Invoke-PwshScript -Stage 'worktreeAudit' -ScriptPath (Join-Path $PSScriptRoot 'task-worktree-audit.ps1') -ScriptArgs @('-Mode', 'Audit', '-RepositoryRoot', $ctx.ProjectRoot) -WorkingDirectory $ctx.ProjectRoot
            $checks.worktreeAudit = [ordered]@{ pass = ($wtAudit.ExitCode -eq 0); exitCode = $wtAudit.ExitCode }
            if ($wtAudit.ExitCode -ne 0) { $allOk = $false }

            $kbDoc = Invoke-PwshScript -Stage 'kbDoctor' -ScriptPath (Join-Path $PSScriptRoot 'kb.ps1') -ScriptArgs @('doctor', '-ProjectRoot', $ctx.ProjectRoot) -WorkingDirectory $ctx.ProjectRoot
            $kbDocData = if ($kbDoc.ExitCode -eq 0) { try { $kbDoc.StdOut | ConvertFrom-Json } catch { $null } } else { $null }
            $checks.kbDoctor = [ordered]@{ pass = ($kbDoc.ExitCode -eq 0 -and $null -ne $kbDocData); data = $kbDocData }
            if (-not $checks.kbDoctor.pass) { $allOk = $false }

            $kbChk = Invoke-PwshScript -Stage 'kbCheck' -ScriptPath (Join-Path $PSScriptRoot 'kb.ps1') -ScriptArgs @('check', '-ProjectRoot', $ctx.ProjectRoot) -WorkingDirectory $ctx.ProjectRoot
            $kbChkData = if ($kbChk.ExitCode -eq 0) { try { $kbChk.StdOut | ConvertFrom-Json } catch { $null } } else { $null }
            $checks.kbCheck = [ordered]@{ pass = ($kbChk.ExitCode -eq 0 -and $null -ne $kbChkData -and $null -ne $kbChkData.result -and $kbChkData.result.integrity -ceq 'pass'); data = $kbChkData }
            if (-not $checks.kbCheck.pass) { $allOk = $false }

            $checks.longPaths = Get-DfLongPathDiagnostics -ProjectRoot $ctx.ProjectRoot

            if ($deep) {
                $mcpSmokeRes = Invoke-PwshScript -Stage 'mcpSmoke' -ScriptPath $PSCommandPath -ScriptArgs @('mcp', 'smoke', '-ProjectRoot', $ctx.ProjectRoot, '-Json') -WorkingDirectory $ctx.ProjectRoot
                $mcpSmokeData = if ($mcpSmokeRes.ExitCode -eq 0) { try { $mcpSmokeRes.StdOut | ConvertFrom-Json } catch { $null } } else { $null }
                $checks.mcpSmoke = [ordered]@{
                    pass = ($mcpSmokeRes.ExitCode -eq 0 -and $null -ne $mcpSmokeData -and $mcpSmokeData.status -ceq 'pass')
                    data = $mcpSmokeData
                }
                if (-not $checks.mcpSmoke.pass) { $allOk = $false }
            }
        } catch [TimeoutException] {
            $timeout = $_.Exception
            if ($timeout.Message -cne 'DF_SUBPROCESS_TIMEOUT') { throw }
            $timeoutReport = [ordered]@{
                status          = 'timeout'
                errorCode       = $timeout.Message
                mode            = $mode
                projectRoot     = $ctx.ProjectRoot
                stage           = $timeout.Data['stage']
                command         = $timeout.Data['command']
                completedChecks = @($checks.Keys)
                checks          = $checks
            }
            Write-DoctorReport -Report $timeoutReport -AsJson ([bool]$parsed.Switches['Json'])
            throw
        }

        if ($deep) {
            try {
                Import-Module (Join-Path $PSScriptRoot 'lib/DepsAudit.psm1') -Force
                $depsData = Invoke-DfDepsAudit -ProjectRoot $ctx.ProjectRoot
                $vulnStatus = [string]$depsData.vulnerabilities.status
                $checks.depsAudit = [ordered]@{
                    pass                 = ($depsData.status -cne 'fail' -and $depsData.policy.status -cne 'FAIL')
                    status               = $depsData.status
                    policyStatus         = $depsData.policy.status
                    resolutionStatus     = $depsData.resolution.status
                    vulnerabilityStatus  = $vulnStatus
                    vulnerabilityCovered = ($vulnStatus -cnotin @('NOT_COVERED', 'FAIL'))
                    coverageNote         = 'Offline supply-chain policy check only; vulnerability DB scan is NOT_COVERED.'
                    stacks               = @($depsData.detectedStacks)
                    summary              = $depsData.summary
                }
            } catch {
                $checks.depsAudit = [ordered]@{
                    pass  = $false
                    error = $_.Exception.Message
                }
            }
            if (-not $checks.depsAudit.pass) { $allOk = $false }

            try {
                Import-Module (Join-Path $PSScriptRoot 'lib/DfMcp.psm1') -Force
                $syncDry = Invoke-DfAgentsSync -ProjectRoot $ctx.ProjectRoot -DryRun
                $checks.agentsSync = [ordered]@{
                    pass             = ($syncDry.status -ceq 'dry_run' -and $syncDry.files.Count -eq 4)
                    adapterCount     = $syncDry.files.Count
                    policyLockSha256 = $syncDry.policyLockSha256
                }
            } catch {
                $checks.agentsSync = [ordered]@{
                    pass  = $false
                    error = $_.Exception.Message
                }
            }
            if (-not $checks.agentsSync.pass) { $allOk = $false }

            $baseSyncData = Get-GitBaseSyncStatus -RepositoryRoot $ctx.ProjectRoot
            $baseSyncPass = if ($release) {
                ($baseSyncData.checked -and $baseSyncData.isSynced -and $baseSyncData.status -ceq 'synced')
            } else {
                ($baseSyncData.status -cne 'fetch_failed') -and ($baseSyncData.isSynced -or -not $baseSyncData.checked)
            }
            $checks.baseSync = [ordered]@{
                pass          = $baseSyncPass
                checked       = $baseSyncData.checked
                status        = $baseSyncData.status
                behindCount   = $baseSyncData.behindCount
                aheadCount    = $baseSyncData.aheadCount
                originMainSha = $baseSyncData.originMainSha
                mergeBaseSha  = $baseSyncData.mergeBaseSha
            }
            if (-not $baseSyncPass) { $allOk = $false }
        }

        if ($release) {
            $mcpVer = if ($checks.mcpSmoke.pass -and $null -ne $checks.mcpSmoke.data -and $checks.mcpSmoke.data.PSObject.Properties['serverVersion']) {
                [string]$checks.mcpSmoke.data.serverVersion
            } else { $null }
            $verPass = ($checks.mcpSmoke.pass -and -not [string]::IsNullOrWhiteSpace($mcpVer) -and $mcpVer -ceq $cliVersion)
            $checks.versionParity = [ordered]@{
                pass       = $verPass
                cliVersion = $cliVersion
                mcpVersion = $mcpVer
            }
            if (-not $verPass) { $allOk = $false }

            $changelogPath = Join-Path $ctx.ProjectRoot 'CHANGELOG.md'
            $changelogExists = Test-Path -LiteralPath $changelogPath -PathType Leaf
            $changelogHasVersion = $false
            if ($changelogExists) {
                $changelogText = [IO.File]::ReadAllText($changelogPath, $utf8)
                $changelogPattern = '(?m)^##\s+' + [regex]::Escape($cliVersion) + '(?:\s|—|$)'
                $changelogHasVersion = ($changelogText -match $changelogPattern)
            }
            $checks.changelogEntry = [ordered]@{
                pass    = ($changelogExists -and $changelogHasVersion)
                version = $cliVersion
                exists  = $changelogExists
            }
            if (-not $checks.changelogEntry.pass) { $allOk = $false }

            $ruGuidePath = Join-Path $ctx.ProjectRoot 'docs/studio-v3-guide.ru.md'
            $enGuidePath = Join-Path $ctx.ProjectRoot 'docs/studio-v3-guide.en.md'
            $ruText = if (Test-Path -LiteralPath $ruGuidePath -PathType Leaf) { [IO.File]::ReadAllText($ruGuidePath, $utf8) } else { $null }
            $enText = if (Test-Path -LiteralPath $enGuidePath -PathType Leaf) { [IO.File]::ReadAllText($enGuidePath, $utf8) } else { $null }
            $missingRu = [Collections.Generic.List[string]]::new()
            $missingEn = [Collections.Generic.List[string]]::new()
            foreach ($cmdName in $dfCommandNames) {
                $cmdPat = 'df ' + [regex]::Escape($cmdName) + '\b'
                if ($null -eq $ruText -or $ruText -notmatch $cmdPat) { $missingRu.Add($cmdName) }
                if ($null -eq $enText -or $enText -notmatch $cmdPat) { $missingEn.Add($cmdName) }
            }
            $missingSectionsRu = [Collections.Generic.List[int]]::new()
            $missingSectionsEn = [Collections.Generic.List[int]]::new()
            foreach ($sec in 1..7) {
                $secPat = '(?m)^##\s+' + $sec + '\.\s+'
                if ($null -eq $ruText -or $ruText -notmatch $secPat) { [void]$missingSectionsRu.Add($sec) }
                if ($null -eq $enText -or $enText -notmatch $secPat) { [void]$missingSectionsEn.Add($sec) }
            }
            $guidesOk = (
                $null -ne $ruText -and
                $null -ne $enText -and
                $missingRu.Count -eq 0 -and
                $missingEn.Count -eq 0 -and
                $missingSectionsRu.Count -eq 0 -and
                $missingSectionsEn.Count -eq 0
            )
            $checks.guidesParity = [ordered]@{
                pass              = $guidesOk
                commandCount      = $dfCommandNames.Count
                missingRu         = @($missingRu)
                missingEn         = @($missingEn)
                missingSectionsRu = @($missingSectionsRu)
                missingSectionsEn = @($missingSectionsEn)
            }
            if (-not $guidesOk) { $allOk = $false }

            $policyLockPath = Join-Path $ctx.ProjectRoot 'rules/policy-lock.json'
            $policyLockValid = $false
            if (Test-Path -LiteralPath $policyLockPath -PathType Leaf) {
                try {
                    $null = [IO.File]::ReadAllText($policyLockPath, $utf8) | ConvertFrom-Json
                    $policyLockValid = $true
                } catch {}
            }
            $catalogPath = Join-Path $ctx.ProjectRoot 'knowledge/catalog.json'
            $catalogValid = $false
            $totalRecords = 0
            $acceptedCount = 0
            $draftCount = 0
            if (Test-Path -LiteralPath $catalogPath -PathType Leaf) {
                try {
                    $catData = [IO.File]::ReadAllText($catalogPath, $utf8) | ConvertFrom-Json
                    $recs = @($catData.records)
                    $totalRecords = $recs.Count
                    $acceptedCount = @($recs | Where-Object { [string]$_.status -ceq 'accepted' }).Count
                    $draftCount = @($recs | Where-Object { [string]$_.status -ceq 'draft' }).Count
                    $catalogValid = $true
                } catch {}
            }
            $kbRelOk = ($policyLockValid -and $catalogValid -and $draftCount -eq 0 -and $acceptedCount -ge 1)
            $checks.kbReleaseReady = [ordered]@{
                pass            = $kbRelOk
                policyLockValid = $policyLockValid
                totalRecords    = $totalRecords
                acceptedCount   = $acceptedCount
                draftCount      = $draftCount
            }
            if (-not $kbRelOk) { $allOk = $false }

            $nodeRuntimeOk = $false
            $nodeVerStr = $null
            $npmVerStr = $null
            $minNodeStr = '20.0.0'
            $minNpmStr = '10.0.0'
            $nodeErr = $null
            try {
                $rtPolicyPath = Join-Path $ctx.ProjectRoot 'config/runtime-support.json'
                if (Test-Path -LiteralPath $rtPolicyPath -PathType Leaf) {
                    $rtPolicy = [IO.File]::ReadAllText($rtPolicyPath, $utf8) | ConvertFrom-Json
                    if ($rtPolicy.PSObject.Properties['node'] -and $null -ne $rtPolicy.node) {
                        if ($rtPolicy.node.minimumVersion) { $minNodeStr = [string]$rtPolicy.node.minimumVersion }
                        if ($rtPolicy.node.npmMinimumVersion) { $minNpmStr = [string]$rtPolicy.node.npmMinimumVersion }
                    }
                }
                $nodeCmd = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
                $npmCmd = Get-Command npm -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
                if ($null -eq $nodeCmd -or $null -eq $npmCmd) {
                    $nodeErr = 'node or npm executable not found on PATH'
                } else {
                    $rawNode = ((& $nodeCmd.Source --version 2>$null) -join '').Trim()
                    $nodeExit = $LASTEXITCODE
                    $rawNpm = ((& $npmCmd.Source --version 2>$null) -join '').Trim()
                    $npmExit = $LASTEXITCODE
                    if ($nodeExit -eq 0 -and $npmExit -eq 0 -and $rawNode -match 'v?(?<ver>\d+\.\d+\.\d+)' -and $rawNpm -match 'v?(?<nver>\d+\.\d+\.\d+)') {
                        $nodeVerStr = ([regex]::Match($rawNode, 'v?(?<ver>\d+\.\d+\.\d+)')).Groups['ver'].Value
                        $npmVerStr = ([regex]::Match($rawNpm, 'v?(?<nver>\d+\.\d+\.\d+)')).Groups['nver'].Value
                        $nodeRuntimeOk = ([version]$nodeVerStr -ge [version]$minNodeStr) -and ([version]$npmVerStr -ge [version]$minNpmStr)
                    } else {
                        $nodeErr = "Unable to parse node/npm version (node='$rawNode', npm='$rawNpm')"
                    }
                }
            } catch {
                $nodeErr = $_.Exception.Message
            }
            $checks.nodeRuntime = [ordered]@{
                pass               = $nodeRuntimeOk
                nodeVersion        = $nodeVerStr
                minimumNodeVersion = $minNodeStr
                npmVersion         = $npmVerStr
                minimumNpmVersion  = $minNpmStr
            }
            if ($nodeErr) { $checks.nodeRuntime['error'] = $nodeErr }
            if (-not $nodeRuntimeOk) { $allOk = $false }
        }

        try {
            Import-Module (Join-Path $PSScriptRoot 'lib/TemplateFeedback.psm1') -Force
            $checks.templateFeedback = Get-DfTemplateDoctorSummary -ProjectRoot $ctx.ProjectRoot
        } catch {
            $checks.templateFeedback = [ordered]@{
                pass  = $false
                mode  = 'error'
                error = $_.Exception.Message
            }
        }

        $report = [ordered]@{
            status      = if ($allOk) { 'pass' } else { 'fail' }
            mode        = $mode
            projectRoot = $ctx.ProjectRoot
            checks      = $checks
        }
        Write-DoctorReport -Report $report -AsJson ([bool]$parsed.Switches['Json'])
        if (-not $allOk) { Fail 'DF_DOCTOR_FAILED' }
        break
    }

    'task' {
        if ($rest.Count -lt 1) { Fail 'DF_TASK_SUBCOMMAND_REQUIRED' }
        $sub = ([string]$rest[0]).Trim().ToLowerInvariant()
        $subRest = @(if ($rest.Count -gt 1) { $rest[1..($rest.Count - 1)] })

        switch ($sub) {
            'new' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('DryRun', 'Json') -ValueFlags @('TaskId', 'Slug', 'Title', 'BaseRef', 'ProjectRoot')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                $taskId = [string]$parsed.Values['TaskId']
                $slug = [string]$parsed.Values['Slug']
                $title = [string]$parsed.Values['Title']
                $baseRef = if ($parsed.Values.Contains('BaseRef')) { [string]$parsed.Values['BaseRef'] } else { 'origin/main' }

                if ($taskId -cnotmatch '\AT-[0-9]{3,}\z') { Fail 'DF_INVALID_TASK_ID' }
                if ($slug -cnotmatch '\A[a-z0-9]+(?:-[a-z0-9]+)*\z') { Fail 'DF_INVALID_TASK_SLUG' }
                $null = Assert-SafeGitRef -RefValue $baseRef -ErrorCode 'DF_INVALID_BASEREF'
                if ([string]::IsNullOrWhiteSpace($title)) { $title = $slug.Replace('-', ' ') }

                $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                if ([string]::IsNullOrWhiteSpace($ctx.AdminRoot)) { Fail 'DF_ADMIN_ROOT_REQUIRED' }

                $repoCfg = Read-JsonIfExists (Join-Path $ctx.ProjectRoot 'config/github/repository.json')
                if ($null -eq $repoCfg -or $null -eq $repoCfg.commitIdentity) { Fail 'DF_REPOSITORY_POLICY_MISSING' }
                $login = [string]$repoCfg.commitIdentity.login
                $uid = [string]$repoCfg.commitIdentity.userId
                if ([string]::IsNullOrWhiteSpace($login) -or $uid -cnotmatch '\A[1-9][0-9]*\z') { Fail 'DF_REPOSITORY_IDENTITY_INVALID' }
                $noreplyDomain = 'users.noreply.github.com'
                $email = "${uid}+${login}@${noreplyDomain}"

                $wtPath = Join-Path $ctx.AdminRoot ".worktrees/$taskId"
                $branchName = "task/$taskId-$slug"
                $cardRel = "tasks/$taskId-$slug.md"
                $cardPath = Join-Path $wtPath $cardRel

                if (Test-Path -LiteralPath $wtPath) { Fail 'DF_WORKTREE_ALREADY_EXISTS' }
                $refCheck = Invoke-CleanGit -WorkingDirectory $ctx.AdminRoot -Arguments @('show-ref', '--verify', '--quiet', "refs/heads/$branchName")
                if ($refCheck.ExitCode -eq 0) { Fail 'DF_BRANCH_ALREADY_EXISTS' }
                $baseCheck = Invoke-CleanGit -WorkingDirectory $ctx.AdminRoot -Arguments @('rev-parse', '--verify', '--end-of-options', "$baseRef^{commit}")
                if ($baseCheck.ExitCode -ne 0) { Fail 'DF_BASE_REF_NOT_FOUND' }

                $result = [ordered]@{
                    status       = if ($parsed.Switches['DryRun']) { 'dry_run' } else { 'created' }
                    taskId       = $taskId
                    slug         = $slug
                    branch       = $branchName
                    baseRef      = $baseRef
                    baseSha      = $baseCheck.StdOut.Trim()
                    worktreePath = $wtPath
                    cardPath     = $cardPath
                    identity     = [ordered]@{ login = $login; userId = $uid }
                }

                if (-not $parsed.Switches['DryRun']) {
                    $addRes = Invoke-CleanGit -WorkingDirectory $ctx.AdminRoot -Arguments @('worktree', 'add', '-b', $branchName, $wtPath, '--end-of-options', $baseRef)
                    if ($addRes.ExitCode -ne 0) { Fail ("DF_WORKTREE_ADD_FAILED:" + $addRes.StdErr.Trim()) }

                    try {
                        $cfgPairs = @(
                            @('core.bare', 'false'),
                            @('core.autocrlf', 'false'),
                            @('user.name', $login),
                            @('user.email', $email),
                            @('user.useConfigOnly', 'true'),
                            @('etalon.identity.login', $login),
                            @('etalon.identity.userId', $uid)
                        )
                        foreach ($pair in $cfgPairs) {
                            $cRes = Invoke-CleanGit -WorkingDirectory $wtPath -Arguments @('config', '--worktree', $pair[0], $pair[1])
                            if ($cRes.ExitCode -ne 0) { Fail ("DF_WORKTREE_CONFIG_FAILED:$($pair[0])") }
                        }
                        $insideRes = Invoke-CleanGit -WorkingDirectory $wtPath -Arguments @('rev-parse', '--is-inside-work-tree')
                        if ($insideRes.ExitCode -ne 0 -or $insideRes.StdOut.Trim() -cne 'true') {
                            Fail 'DF_WORKTREE_NOT_INSIDE_TREE'
                        }

                        $tasksDir = Split-Path -Parent $cardPath
                        if (-not (Test-Path -LiteralPath $tasksDir -PathType Container)) {
                            [void][IO.Directory]::CreateDirectory($tasksDir)
                        }
                        $cardLines = @(
                            "# $taskId — $title",
                            '',
                            'Статус: in_progress',
                            '',
                            '## Зона файлов',
                            '',
                            "- ``$cardRel``",
                            '',
                            '## Приёмка',
                            '',
                            '- Заполнить критерии приёмки и список изменяемых файлов до коммита.'
                        )
                        $cardBody = ($cardLines -join "`n") + "`n"
                        [IO.File]::WriteAllText($cardPath, $cardBody, $utf8)
                    } catch {
                        $null = Invoke-CleanGit -WorkingDirectory $ctx.AdminRoot -Arguments @('worktree', 'remove', '--force', $wtPath)
                        $null = Invoke-CleanGit -WorkingDirectory $ctx.AdminRoot -Arguments @('worktree', 'prune')
                        $null = Invoke-CleanGit -WorkingDirectory $ctx.AdminRoot -Arguments @('branch', '-D', $branchName)
                        throw
                    }
                }

                Write-OutputResult -Data $result -AsJson ([bool]$parsed.Switches['Json'])
                break
            }

            'list' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Json') -ValueFlags @('ProjectRoot')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                # A linked worktree's core.bare=false can hide the bare record in Git's list.
                $listRoot = $ctx.ProjectRoot
                if ($ctx.AdminRoot -and $ctx.AdminRoot -ine $ctx.ProjectRoot -and
                    [IO.File]::Exists((Join-Path $ctx.ProjectRoot '.git'))) {
                    $adminBare = Invoke-CleanGit -WorkingDirectory $ctx.AdminRoot -Arguments @('rev-parse', '--is-bare-repository')
                    if ($adminBare.ExitCode -eq 0 -and $adminBare.StdOut.Trim() -ceq 'true') {
                        $listRoot = $ctx.AdminRoot
                    }
                }
                $wtRes = Invoke-CleanGit -WorkingDirectory $listRoot -Arguments @('worktree', 'list', '--porcelain')
                if ($wtRes.ExitCode -ne 0) { Fail 'DF_WORKTREE_LIST_FAILED' }

                $items = [Collections.Generic.List[object]]::new()
                $cur = [ordered]@{ path = $null; head = $null; branch = $null; bare = $false }
                foreach ($line in (@($wtRes.StdOut -split "`r?`n") + '')) {
                    if ([string]::IsNullOrEmpty($line)) {
                        if ($cur.path) {
                            $stRes = $null
                            if (-not $cur.bare -and (Test-Path -LiteralPath $cur.path -PathType Container)) {
                                $stRes = Invoke-CleanGit -WorkingDirectory $cur.path -Arguments @('status', '--porcelain')
                            }
                            $items.Add((Get-DfTaskListItem -Entry $cur -GitStatus $stRes))
                        }
                        $cur = [ordered]@{ path = $null; head = $null; branch = $null; bare = $false }
                        continue
                    }
                    if ($line.StartsWith('worktree ', [StringComparison]::Ordinal)) { $cur.path = $line.Substring(9); continue }
                    if ($line.StartsWith('HEAD ', [StringComparison]::Ordinal)) { $cur.head = $line.Substring(5); continue }
                    if ($line.StartsWith('branch refs/heads/', [StringComparison]::Ordinal)) { $cur.branch = $line.Substring(18); continue }
                    if ($line -ceq 'bare') { $cur.bare = $true; continue }
                }
                $data = [ordered]@{ count = $items.Count; worktrees = @($items) }
                Write-OutputResult -Data $data -AsJson ([bool]$parsed.Switches['Json']) -HumanFormatter {
                    param($d)
                    $bare = @($d.worktrees | Where-Object bare).Count
                    $missing = @($d.worktrees | Where-Object state -CEQ 'missing').Count
                    $workingDirs = $d.count - $bare - $missing
                    "registered=$($d.count) bare=$bare workingDirs=$workingDirs missing=$missing"
                    $d.worktrees | Format-Table state, branch, head, path -AutoSize
                }
                break
            }

            'scope' {
                $parsed = Parse-CliTokens -Tokens $subRest -ValueFlags @('TaskId', 'BaseRef', 'ProjectRoot')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                $taskId = [string]$parsed.Values['TaskId']
                if ($taskId -cnotmatch '\AT-[0-9]{3,}\z') { Fail 'DF_INVALID_TASK_ID' }
                $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                $scopeArgs = @{
                    TaskId      = $taskId
                    ProjectRoot = $ctx.ProjectRoot
                }
                if ($parsed.Values.Contains('BaseRef')) { $scopeArgs['BaseRef'] = [string]$parsed.Values['BaseRef'] }
                & (Join-Path $PSScriptRoot 'verify-task-scope.ps1') @scopeArgs
                # An in-process .ps1 may complete without setting a native exit code.
                if (-not $?) { Fail 'DF_TASK_SCOPE_FAILED' }
                break
            }

            'audit' {
                $evidenceFlags = @('TaskId','Number','HeadSha','BaseSha','MergeResultSha','RunId')
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Json','HostedEvidence') -ValueFlags (@('ProjectRoot','ClosureSha') + $evidenceFlags)
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                $asJson = [bool]$parsed.Switches['Json']
                if ($parsed.Switches['HostedEvidence']) {
                    if ($parsed.Values.Contains('ProjectRoot') -or @($evidenceFlags | Where-Object { -not $parsed.Values.Contains($_) }).Count -gt 0) {
                        Fail 'DF_TASK_AUDIT_EVIDENCE_ARGS'
                    }
                    $preflightArgs = @{
                        MergedTaskId = $parsed.Values['TaskId']
                        Number = $parsed.Values['Number']
                        HeadSha = $parsed.Values['HeadSha']
                        BaseSha = $parsed.Values['BaseSha']
                        MergeResultSha = $parsed.Values['MergeResultSha']
                        RunId = $parsed.Values['RunId']
                    }
                    if ($parsed.Values.Contains('ClosureSha')) {
                        $preflightArgs['ClosureSha'] = $parsed.Values['ClosureSha']
                    }
                    $verified = & (Join-Path $PSScriptRoot 'github/check-squash-preflight.ps1') @preflightArgs | ConvertFrom-Json
                    Write-OutputResult -Data $verified -AsJson $asJson -HumanFormatter {
                        param($item)
                        "TASK-HOSTED-EVIDENCE=PASS $($item.taskId) PR #$($item.prNumber) squash=$($item.squashSha)"
                        $item.jobUrl
                    }
                    break
                }
                if ($parsed.Values.Contains('ClosureSha') -or @($evidenceFlags | Where-Object { $parsed.Values.Contains($_) }).Count -gt 0) {
                    Fail 'DF_TASK_AUDIT_EVIDENCE_ARGS'
                }
                $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                $wtAuditRes = Invoke-PwshScript -Stage 'worktreeAudit' -ScriptPath (Join-Path $PSScriptRoot 'task-worktree-audit.ps1') -ScriptArgs @('-Mode', 'Audit', '-RepositoryRoot', $ctx.ProjectRoot) -WorkingDirectory $ctx.ProjectRoot
                $wtAuditExit = $wtAuditRes.ExitCode
                if (-not $asJson) {
                    foreach ($line in @($wtAuditRes.StdOut -split "`r?`n")) {
                        if (-not [string]::IsNullOrEmpty($line)) { Write-Output $line }
                    }
                }

                $activeTaskId = $null
                $branchRes = Invoke-CleanGit -WorkingDirectory $ctx.ProjectRoot -Arguments @('symbolic-ref', '--quiet', '--short', 'HEAD')
                if ($branchRes.ExitCode -eq 0 -and $branchRes.StdOut.Trim() -match '\Atask/(T-[0-9]{3,})(?:-|$)') {
                    $activeTaskId = $Matches[1]
                }

                $baseRef = $null
                foreach ($candRef in @('origin/main', 'main')) {
                    $ver = Invoke-CleanGit -WorkingDirectory $ctx.ProjectRoot -Arguments @('rev-parse', '--verify', '--quiet', '--end-of-options', "$candRef^{commit}")
                    if ($ver.ExitCode -eq 0) {
                        $baseRef = $candRef
                        break
                    }
                }

                $staleCards = [Collections.Generic.List[string]]::new()
                if ($baseRef -and [IO.Directory]::Exists((Join-Path $ctx.ProjectRoot 'tasks'))) {
                    $treeRes = Invoke-CleanGit -WorkingDirectory $ctx.ProjectRoot -Arguments @('ls-tree', '--name-only', $baseRef, '--', 'tasks/')
                    if ($treeRes.ExitCode -eq 0) {
                        foreach ($entry in @($treeRes.StdOut -split "`r?`n")) {
                            $relPath = $entry.Trim()
                            if ($relPath -match '\Atasks/(T-\d+)-.*\.md\z') {
                                $tid = $Matches[1]
                                if ($tid -ceq $activeTaskId) { continue }
                                $fullCardPath = Join-Path $ctx.ProjectRoot $relPath
                                if ([IO.File]::Exists($fullCardPath)) {
                                    $cardText = [IO.File]::ReadAllText($fullCardPath, $utf8)
                                    $st = Get-DfTaskCardStatus -RawText $cardText
                                    if ($st -ceq 'in_progress') {
                                        $staleCards.Add($tid)
                                    }
                                }
                            }
                        }
                    }
                }

                Import-Module (Join-Path $PSScriptRoot 'lib/TaskCard.psm1')
                $missingAcceptance = [Collections.Generic.SortedSet[string]]::new([StringComparer]::Ordinal)
                $tasksDir = Join-Path $ctx.ProjectRoot 'tasks'
                if ([IO.Directory]::Exists($tasksDir)) {
                    $cards = Invoke-CleanGit -WorkingDirectory $ctx.ProjectRoot -Arguments @('-c','core.quotePath=false','ls-files','--','tasks/')
                    if ($cards.ExitCode -ne 0 -and $wtAuditExit -eq 0) { Fail 'DF_TASK_AUDIT_CARD_LIST_FAILED' }
                    foreach ($cardPath in @($cards.StdOut -split '\r?\n')) {
                        if ($cardPath -cnotmatch '\Atasks/(?<id>T-[0-9]{3,})(?:-[^/\\]+)?\.md\z') { continue }
                        $id = $Matches.id
                        $card = Get-Item -LiteralPath (Join-Path $ctx.ProjectRoot $cardPath) -Force -ErrorAction SilentlyContinue
                        if (!$card -or $card.PSIsContainer -or ($card.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
                            ($card.Directory.Attributes -band [IO.FileAttributes]::ReparsePoint)) { continue }
                        $text = [IO.File]::ReadAllText($card.FullName, $utf8)
                        if ((Get-DfTaskCardStatus -RawText $text) -cin @('done', 'merged') -and
                            [string]::IsNullOrWhiteSpace((Get-DfTaskCardAcceptanceText -RawText $text))) {
                            [void]$missingAcceptance.Add($id)
                        }
                    }
                }

                $auditOk = ($wtAuditExit -eq 0 -and $staleCards.Count -eq 0)
                if ($asJson) {
                    $auditPayload = [ordered]@{
                        status                 = if ($auditOk) { 'pass' } else { 'fail' }
                        worktreeAuditOk        = ($wtAuditExit -eq 0)
                        baseRef                = $baseRef
                        activeTaskId           = $activeTaskId
                        staleCount             = $staleCards.Count
                        staleCards             = @($staleCards)
                        missingAcceptanceCount = $missingAcceptance.Count
                        missingAcceptanceCards = @($missingAcceptance)
                    }
                    Write-OutputResult -Data $auditPayload -AsJson $true
                } else {
                    foreach ($tid in $staleCards) {
                        Write-Output "STALE-TASK-CARD: $tid (merged in $baseRef but status is in_progress)"
                    }
                    foreach ($tid in $missingAcceptance) {
                        Write-Output "MISSING-TASK-ACCEPTANCE: $tid"
                    }
                    if ($staleCards.Count -eq 0) {
                        Write-Output 'TASK-CARD-AUDIT=PASS (0 stale merged in_progress cards)'
                    }
                }
                if ($wtAuditExit -ne 0) { exit $wtAuditExit }
                if ($staleCards.Count -gt 0) { Fail 'DF_TASK_AUDIT_STALE_CARDS' }
                break
            }

            'sync' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Fetch', 'Strict', 'Json') -ValueFlags @('ProjectRoot')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                $syncData = Get-GitBaseSyncStatus -RepositoryRoot $ctx.ProjectRoot -Fetch:([bool]$parsed.Switches['Fetch'])
                Write-OutputResult -Data ([pscustomobject]$syncData) -AsJson ([bool]$parsed.Switches['Json'])
                if ($parsed.Switches['Strict']) {
                    if ($syncData.status -ceq 'fetch_failed') { Fail 'DF_TASK_FETCH_FAILED' }
                    if (-not $syncData.checked -or -not $syncData.isSynced) { Fail "DF_TASK_BEHIND_ORIGIN_MAIN:$($syncData.behindCount)" }
                }
                break
            }

            'gc' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('DryRun', 'Json', 'IncludeMergedWorktrees', 'Fetch', 'ForceDeleteInbox') -ValueFlags @('BaseRef', 'ProjectRoot')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                $dryRun = [bool]$parsed.Switches['DryRun']
                $includeMergedWorktrees = [bool]$parsed.Switches['IncludeMergedWorktrees']
                $currentRootFull = [IO.Path]::GetFullPath($ctx.ProjectRoot).TrimEnd([IO.Path]::DirectorySeparatorChar, [IO.Path]::AltDirectorySeparatorChar)

                if ($parsed.Switches['Fetch']) {
                    $gcFetch = Invoke-CleanGit -WorkingDirectory $ctx.ProjectRoot -Arguments @('fetch', 'origin', 'main')
                    if ($gcFetch.ExitCode -ne 0) { Fail 'DF_GC_FETCH_FAILED' }
                }

                $baseRef = if ($parsed.Values.Contains('BaseRef')) {
                    [string]$parsed.Values['BaseRef']
                } else {
                    $origChk = Invoke-CleanGit -WorkingDirectory $ctx.ProjectRoot -Arguments @('rev-parse', '--verify', '--quiet', 'origin/main')
                    if ($origChk.ExitCode -eq 0) { 'origin/main' } else { 'main' }
                }
                $null = Assert-SafeGitRef -RefValue $baseRef -ErrorCode 'DF_GC_INVALID_BASEREF'
                $baseVerify = Invoke-CleanGit -WorkingDirectory $ctx.ProjectRoot -Arguments @('rev-parse', '--verify', '--quiet', '--end-of-options', "$baseRef^{commit}")
                if ($baseVerify.ExitCode -ne 0) { Fail "DF_GC_INVALID_BASEREF:$baseRef" }

                $activeBranches = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::Ordinal)
                $worktreePathByBranch = @{}
                $wtListRes = Invoke-CleanGit -WorkingDirectory $ctx.ProjectRoot -Arguments @('worktree', 'list', '--porcelain')
                if ($wtListRes.ExitCode -ne 0) { Fail 'DF_WORKTREE_LIST_FAILED' }
                $curWtPath = $null
                $curWtBranch = $null
                foreach ($line in (@($wtListRes.StdOut -split "`r?`n") + '')) {
                    if ([string]::IsNullOrEmpty($line)) {
                        if ($curWtBranch) {
                            $null = $activeBranches.Add($curWtBranch)
                            if ($curWtPath) { $worktreePathByBranch[$curWtBranch] = [IO.Path]::GetFullPath($curWtPath) }
                        }
                        $curWtPath = $null
                        $curWtBranch = $null
                        continue
                    }
                    if ($line.StartsWith('worktree ', [StringComparison]::Ordinal)) { $curWtPath = $line.Substring(9).Trim(); continue }
                    if ($line.StartsWith('branch refs/heads/', [StringComparison]::Ordinal)) { $curWtBranch = $line.Substring(18).Trim(); continue }
                }

                $quarantine = Get-DfQuarantinedBranches -ProjectRoot $ctx.ProjectRoot

                $refsRes = Invoke-CleanGit -WorkingDirectory $ctx.ProjectRoot -Arguments @('for-each-ref', '--format=%(refname:short)', 'refs/heads/task/')
                if ($refsRes.ExitCode -ne 0) { Fail 'DF_GC_BRANCH_LIST_FAILED' }
                $taskBranches = @($refsRes.StdOut -split "`r?`n" | ForEach-Object { $_.Trim() } | Where-Object { $_ })

                $eligible = [Collections.Generic.List[string]]::new()
                $deleted = [Collections.Generic.List[string]]::new()
                $eligibleWorktrees = [Collections.Generic.List[string]]::new()
                $removedWorktrees = [Collections.Generic.List[string]]::new()
                $skippedActive = [Collections.Generic.List[string]]::new()
                $skippedDirtyWorktree = [Collections.Generic.List[string]]::new()
                $skippedInboxPending = [Collections.Generic.List[string]]::new()
                $skippedQuarantined = [Collections.Generic.List[string]]::new()
                $skippedUnmerged = [Collections.Generic.List[string]]::new()
                $forceDeleteBranches = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::Ordinal)
                $prunableWorktrees = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::Ordinal)

                $commitPatchIdCache = @{}
                $basePatchSetByMb = @{}
                $getGitPatchId = {
                    param([string]$WorkingDirectory, [string[]]$DiffArgs)
                    $gitExe = (Get-Command git -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1)
                    if ($null -eq $gitExe) { return $null }
                    $diffRes = Invoke-CleanGit -WorkingDirectory $WorkingDirectory -Arguments $DiffArgs
                    if ($diffRes.ExitCode -ne 0 -or [string]::IsNullOrWhiteSpace($diffRes.StdOut)) { return @() }
                    $psiP = [Diagnostics.ProcessStartInfo]::new($gitExe.Source)
                    $psiP.UseShellExecute = $false; $psiP.RedirectStandardInput = $true; $psiP.RedirectStandardOutput = $true; $psiP.RedirectStandardError = $true
                    $psiP.StandardInputEncoding = $utf8; $psiP.StandardOutputEncoding = $utf8; $psiP.StandardErrorEncoding = $utf8
                    foreach ($k in @($psiP.Environment.Keys)) { if ($k.StartsWith('GIT_', [StringComparison]::OrdinalIgnoreCase)) { $null = $psiP.Environment.Remove($k) } }
                    $psiP.ArgumentList.Add('patch-id'); $psiP.ArgumentList.Add('--stable')
                    $procP = [Diagnostics.Process]::Start($psiP)
                    try {
                        $outTask = $procP.StandardOutput.ReadToEndAsync()
                        $errTask = $procP.StandardError.ReadToEndAsync()
                        $procP.StandardInput.Write($diffRes.StdOut)
                        $procP.StandardInput.Close()
                        if (-not $procP.WaitForExit(30000)) { try { if (-not $procP.HasExited) { $procP.Kill($true) } } catch {}; return @() }
                        $outP = $outTask.GetAwaiter().GetResult()
                        $null = $errTask.GetAwaiter().GetResult()
                        if ($procP.ExitCode -ne 0) { return @() }
                        return @(foreach ($pl in ($outP -split "`r?`n")) {
                            $pt = $pl.Trim()
                            if ($pt -match '^([0-9a-f]{40})\b') { $Matches[1] }
                        })
                    } finally {
                        $procP.Dispose()
                    }
                }
                $getCommitPatchIdMap = {
                    param([string]$WorkingDirectory, [string[]]$CommitShas)
                    $result = @{}
                    $gitExe = (Get-Command git -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1)
                    if ($null -eq $gitExe -or $CommitShas.Count -eq 0) { return $result }
                    for ($offset = 0; $offset -lt $CommitShas.Count; $offset += 40) {
                        $limit = [Math]::Min(40, $CommitShas.Count - $offset)
                        $chunk = @($CommitShas[$offset..($offset + $limit - 1)])
                        $diffRes = Invoke-CleanGit -WorkingDirectory $WorkingDirectory -Arguments (@('log', '-p', '--no-walk=unsorted', '--end-of-options') + $chunk)
                        if ($diffRes.ExitCode -ne 0) { continue }
                        foreach ($cSha in $chunk) { $result[$cSha] = '' }
                        if ([string]::IsNullOrWhiteSpace($diffRes.StdOut)) { continue }
                        $psiP = [Diagnostics.ProcessStartInfo]::new($gitExe.Source)
                        $psiP.UseShellExecute = $false; $psiP.RedirectStandardInput = $true; $psiP.RedirectStandardOutput = $true; $psiP.RedirectStandardError = $true
                        $psiP.StandardInputEncoding = $utf8; $psiP.StandardOutputEncoding = $utf8; $psiP.StandardErrorEncoding = $utf8
                        foreach ($k in @($psiP.Environment.Keys)) { if ($k.StartsWith('GIT_', [StringComparison]::OrdinalIgnoreCase)) { $null = $psiP.Environment.Remove($k) } }
                        $psiP.ArgumentList.Add('patch-id'); $psiP.ArgumentList.Add('--stable')
                        $procP = [Diagnostics.Process]::Start($psiP)
                        try {
                            $outTask = $procP.StandardOutput.ReadToEndAsync()
                            $errTask = $procP.StandardError.ReadToEndAsync()
                            $procP.StandardInput.Write($diffRes.StdOut)
                            $procP.StandardInput.Close()
                            if (-not $procP.WaitForExit(30000)) {
                                try { if (-not $procP.HasExited) { $procP.Kill($true) } } catch {}
                                foreach ($cSha in $chunk) { $null = $result.Remove($cSha) }
                                continue
                            }
                            $outP = $outTask.GetAwaiter().GetResult()
                            $null = $errTask.GetAwaiter().GetResult()
                            if ($procP.ExitCode -ne 0) {
                                foreach ($cSha in $chunk) { $null = $result.Remove($cSha) }
                                continue
                            }
                            foreach ($pl in ($outP -split "`r?`n")) {
                                $pt = $pl.Trim()
                                if ($pt -match '^([0-9a-f]{40})\s+([0-9a-f]{40})\b') {
                                    $result[$Matches[2]] = $Matches[1]
                                }
                            }
                        } finally {
                            $procP.Dispose()
                        }
                    }
                    return $result
                }

                foreach ($br in $taskBranches) {
                    $taskPrefix = $br.Split('-', 3) | Select-Object -First 2
                    if ($quarantine.Branches.Contains($br) -or $quarantine.RecoveryPrefixes.Contains(($taskPrefix -join '-'))) {
                        $skippedQuarantined.Add($br)
                        continue
                    }

                    $anc = Invoke-CleanGit -WorkingDirectory $ctx.ProjectRoot -Arguments @('merge-base', '--is-ancestor', '--end-of-options', $br, $baseRef)
                    $isMerged = $false
                    if ($anc.ExitCode -eq 0) {
                        $isMerged = $true
                    } elseif ($anc.ExitCode -eq 1) {
                        $chRes = Invoke-CleanGit -WorkingDirectory $ctx.ProjectRoot -Arguments @('cherry', '--end-of-options', $baseRef, $br)
                        if ($chRes.ExitCode -ne 0) { Fail "DF_GC_CHERRY_FAILED:$br" }
                        $chLines = @($chRes.StdOut -split "`r?`n" | ForEach-Object { $_.Trim() } | Where-Object { $_ })
                        $hasMinus = (@($chLines | Where-Object { $_.StartsWith('- ', [StringComparison]::Ordinal) }).Count -ge 1)
                        $hasPlus = (@($chLines | Where-Object { $_.StartsWith('+ ', [StringComparison]::Ordinal) }).Count -ge 1)
                        if ($hasMinus -and -not $hasPlus) {
                            $isMerged = $true
                        } elseif ($hasPlus) {
                            $mbRes = Invoke-CleanGit -WorkingDirectory $ctx.ProjectRoot -Arguments @('merge-base', '--end-of-options', $baseRef, $br)
                            if ($mbRes.ExitCode -eq 0 -and -not [string]::IsNullOrWhiteSpace($mbRes.StdOut)) {
                                $mbSha = $mbRes.StdOut.Trim()
                                $brPids = @(& $getGitPatchId $ctx.ProjectRoot @('diff', '--no-ext-diff', $mbSha, $br))
                                if ($brPids.Count -eq 1) {
                                    if (-not $basePatchSetByMb.ContainsKey($mbSha)) {
                                        $revRes = Invoke-CleanGit -WorkingDirectory $ctx.ProjectRoot -Arguments @('rev-list', '--no-merges', '--first-parent', "$mbSha..$baseRef")
                                        $baseSet = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::Ordinal)
                                        if ($revRes.ExitCode -eq 0 -and -not [string]::IsNullOrWhiteSpace($revRes.StdOut)) {
                                            $revCommits = @($revRes.StdOut -split "`r?`n" | ForEach-Object { $_.Trim() } | Where-Object { $_ -match '^[0-9a-f]{40}$' })
                                            $missingCommits = @($revCommits | Where-Object { -not $commitPatchIdCache.ContainsKey($_) })
                                            if ($missingCommits.Count -gt 0) {
                                                $fetchedMap = & $getCommitPatchIdMap $ctx.ProjectRoot $missingCommits
                                                foreach ($kvp in $fetchedMap.GetEnumerator()) {
                                                    $commitPatchIdCache[$kvp.Key] = [string]$kvp.Value
                                                }
                                            }
                                            foreach ($rc in $revCommits) {
                                                if ($commitPatchIdCache.ContainsKey($rc)) {
                                                    $pidVal = [string]$commitPatchIdCache[$rc]
                                                    if (-not [string]::IsNullOrEmpty($pidVal)) {
                                                        $null = $baseSet.Add($pidVal)
                                                    }
                                                }
                                            }
                                        }
                                        $basePatchSetByMb[$mbSha] = $baseSet
                                    }
                                    if ($basePatchSetByMb[$mbSha].Contains($brPids[0])) {
                                        $isMerged = $true
                                    }
                                }
                            }
                        }
                    } else {
                        Fail "DF_GC_MERGE_BASE_FAILED:$br"
                    }

                    if ($activeBranches.Contains($br)) {
                        if (-not $includeMergedWorktrees) {
                            $skippedActive.Add($br)
                            continue
                        }
                        $wtPath = $worktreePathByBranch[$br]
                        $wtNorm = if ($wtPath) { $wtPath.TrimEnd([IO.Path]::DirectorySeparatorChar, [IO.Path]::AltDirectorySeparatorChar) } else { '' }
                        if ([string]::IsNullOrWhiteSpace($wtPath) -or [string]::Equals($wtNorm, $currentRootFull, [StringComparison]::OrdinalIgnoreCase)) {
                            $skippedActive.Add($br)
                            continue
                        }
                        if (-not $isMerged) {
                            $skippedUnmerged.Add($br)
                            continue
                        }
                        if (-not [IO.Directory]::Exists($wtPath)) {
                            $null = $prunableWorktrees.Add($br)
                            $eligibleWorktrees.Add($br)
                            $eligible.Add($br)
                            $null = $forceDeleteBranches.Add($br)
                            continue
                        }
                        $wtStatus = Invoke-CleanGit -WorkingDirectory $wtPath -Arguments @('status', '--porcelain=v1', '--untracked-files=all', '--ignore-submodules=none')
                        if ($wtStatus.ExitCode -ne 0 -or -not [string]::IsNullOrWhiteSpace($wtStatus.StdOut)) {
                            $skippedDirtyWorktree.Add($br)
                            continue
                        }
                        if (-not $parsed.Switches['ForceDeleteInbox']) {
                            $wtInboxDir = Join-Path $wtPath 'data/knowledge/inbox'
                            if ([IO.Directory]::Exists($wtInboxDir)) {
                                $wtInboxAttr = [IO.File]::GetAttributes($wtInboxDir)
                                if (($wtInboxAttr -band [IO.FileAttributes]::ReparsePoint) -eq 0) {
                                    $pendingInbox = @(Get-ChildItem -LiteralPath $wtInboxDir -File -Force | Where-Object { $_.Extension -in @('.json', '.part') })
                                    if ($pendingInbox.Count -gt 0) {
                                        $skippedInboxPending.Add($br)
                                        continue
                                    }
                                }
                            }
                        }
                        $eligibleWorktrees.Add($br)
                        $eligible.Add($br)
                        $null = $forceDeleteBranches.Add($br)
                        continue
                    }

                    if ($isMerged) {
                        $eligible.Add($br)
                        $null = $forceDeleteBranches.Add($br)
                    } else {
                        $skippedUnmerged.Add($br)
                    }
                }

                if (-not $dryRun) {
                    foreach ($br in $eligibleWorktrees) {
                        if ($prunableWorktrees.Contains($br)) {
                            $removedWorktrees.Add($br)
                            continue
                        }
                        $wtPath = $worktreePathByBranch[$br]
                        $rmWt = Invoke-CleanGit -WorkingDirectory $ctx.ProjectRoot -Arguments @('worktree', 'remove', $wtPath)
                        if ($rmWt.ExitCode -ne 0) { Fail "DF_GC_WORKTREE_REMOVE_FAILED:$br" }
                        $removedWorktrees.Add($br)
                    }
                    $prunePre = Invoke-CleanGit -WorkingDirectory $ctx.ProjectRoot -Arguments @('worktree', 'prune')
                    if ($prunePre.ExitCode -ne 0) { Fail 'DF_GC_PRUNE_FAILED' }
                    foreach ($br in $eligible) {
                        $delFlag = if ($forceDeleteBranches.Contains($br)) { '-D' } else { '-d' }
                        $del = Invoke-CleanGit -WorkingDirectory $ctx.ProjectRoot -Arguments @('branch', $delFlag, $br)
                        if ($del.ExitCode -ne 0) { Fail "DF_GC_DELETE_FAILED:$br" }
                        $deleted.Add($br)
                    }
                    $pruneRes = Invoke-CleanGit -WorkingDirectory $ctx.ProjectRoot -Arguments @('worktree', 'prune')
                    if ($pruneRes.ExitCode -ne 0) { Fail 'DF_GC_PRUNE_FAILED' }
                }

                $gcPayload = [ordered]@{
                    status                 = if ($dryRun) { 'dry_run' } else { 'cleaned' }
                    baseRef                = $baseRef
                    includeMergedWorktrees = $includeMergedWorktrees
                    eligibleCount          = $eligible.Count
                    deletedCount           = $deleted.Count
                    eligible               = @($eligible)
                    deleted                = @($deleted)
                    eligibleWorktrees      = @($eligibleWorktrees)
                    removedWorktrees       = @($removedWorktrees)
                    skippedActiveWorktree  = @($skippedActive)
                    skippedDirtyWorktree   = @($skippedDirtyWorktree)
                    skippedInboxPending    = @($skippedInboxPending)
                    skippedQuarantined     = @($skippedQuarantined)
                    skippedUnmerged        = @($skippedUnmerged)
                }
                Write-OutputResult -Data $gcPayload -AsJson ([bool]$parsed.Switches['Json'])
                break
            }

            'packet' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Json', 'IncludeManualRelay') -ValueFlags @('TaskId', 'RiskProfile', 'NdaLevel', 'ProviderClass', 'ProjectRoot')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                if (-not $parsed.Values.Contains('TaskId')) { Fail 'DF_TASK_ID_REQUIRED' }
                $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                Import-Module (Join-Path $PSScriptRoot 'lib/StudioWorkflow.psm1') -Force
                $pkArgs = @{
                    ProjectRoot = $ctx.ProjectRoot
                    TaskId      = [string]$parsed.Values['TaskId']
                }
                if ($parsed.Values.Contains('RiskProfile')) { $pkArgs['RiskProfile'] = [string]$parsed.Values['RiskProfile'] }
                if ($parsed.Values.Contains('NdaLevel')) { $pkArgs['NdaLevel'] = [string]$parsed.Values['NdaLevel'] }
                if ($parsed.Values.Contains('ProviderClass')) { $pkArgs['ProviderClass'] = [string]$parsed.Values['ProviderClass'] }
                if ($parsed.Switches['IncludeManualRelay']) { $pkArgs['IncludeManualRelay'] = $true }
                $pkRes = Get-DfTaskPacket @pkArgs
                Write-OutputResult -Data $pkRes -AsJson ([bool]$parsed.Switches['Json'])
                if ($pkRes.status -ceq 'fail') { Fail 'DF_TASK_PACKET_FAILED' }
                break
            }
            'index' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Write', 'DryRun', 'Json') -ValueFlags @('ProjectRoot')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                Assert-NotBareAdminRoot $ctx
                $tasksDir = Join-Path $ctx.ProjectRoot 'tasks'
                if (-not [IO.Directory]::Exists($tasksDir)) { Fail 'DF_TASKS_DIR_MISSING' }
                $cards = @(Get-ChildItem -LiteralPath $tasksDir -Filter 'T-*.md' -File | Where-Object { $_.Name -match '^T-(\d+)-.*\.md$' } | Sort-Object { [int]([regex]::Match($_.Name, '^T-(\d+)-').Groups[1].Value) }, Name)
                $rows = [Collections.Generic.List[object]]::new()
                $counts = [ordered]@{}
                $presentNums = [System.Collections.Generic.HashSet[int]]::new()
                $maxNum = 0
                foreach ($c in $cards) {
                    $mId = [regex]::Match($c.Name, '^(T-\d+)-')
                    $tid = $mId.Groups[1].Value
                    if ($tid -match '^T-(\d+)$') {
                        $numVal = [int]$Matches[1]
                        $null = $presentNums.Add($numVal)
                        if ($numVal -gt $maxNum) { $maxNum = $numVal }
                    }
                    $rawTxt = [IO.File]::ReadAllText($c.FullName, $utf8)
                    $st = Get-DfTaskCardStatus -RawText $rawTxt
                    $h1Match = [regex]::Match($rawTxt, '(?m)^#\s+(.+)$')
                    $h1 = if ($h1Match.Success) { ($h1Match.Groups[1].Value -replace '\|', '/').Trim() } else { $c.BaseName }
                    if (-not $counts.Contains($st)) { $counts[$st] = 0 }
                    $counts[$st] = [int]$counts[$st] + 1
                    $rows.Add([pscustomobject][ordered]@{ taskId = $tid; status = $st; title = $h1; file = $c.Name })
                }
                $skippedIds = [Collections.Generic.List[string]]::new()
                for ($n = 1; $n -lt $maxNum; $n++) {
                    if (-not $presentNums.Contains($n)) {
                        $skippedIds.Add(('T-{0:D3}' -f $n))
                    }
                }
                $mdLines = [Collections.Generic.List[string]]::new()
                $mdLines.Add('# Tasks Index')
                $mdLines.Add('')
                $mdLines.Add("Generated by ``df task index`` (``$cliVersion``). Total tasks: **$($rows.Count)**.")
                if ($skippedIds.Count -gt 0) {
                    $mdLines.Add('')
                    $mdLines.Add("Skipped historical IDs ($($skippedIds.Count)): " + ($skippedIds -join ', ') + '.')
                }
                $mdLines.Add('')
                $mdLines.Add('| Task ID | Status | Title | Card |')
                $mdLines.Add('|---|---|---|---|')
                foreach ($r in $rows) {
                    $mdLines.Add("| $($r.taskId) | $($r.status) | $($r.title) | [$($r.file)]($($r.file)) |")
                }
                $mdText = (($mdLines -join "`n") -replace "`r`n", "`n").TrimEnd() + "`n"
                $indexPath = Join-Path $tasksDir 'INDEX.md'
                $written = $false
                if ($parsed.Switches['Write'] -and -not $parsed.Switches['DryRun']) {
                    $tmpIdx = "$indexPath.tmp.$([guid]::NewGuid().ToString('N'))"
                    try {
                        [IO.File]::WriteAllBytes($tmpIdx, $utf8.GetBytes($mdText))
                        [IO.File]::Move($tmpIdx, $indexPath, $true)
                    } catch {
                        if ([IO.File]::Exists($tmpIdx)) { [IO.File]::Delete($tmpIdx) }
                        throw
                    }
                    $written = $true
                }
                $idxRes = [pscustomobject][ordered]@{
                    status         = if ($written) { 'written' } elseif ($parsed.Switches['DryRun']) { 'dry_run' } else { 'ok' }
                    totalTasks     = $rows.Count
                    skippedCount   = $skippedIds.Count
                    skippedTaskIds = @($skippedIds)
                    statusCounts   = $counts
                    outPath        = if ($written) { $indexPath } else { $null }
                    markdown       = $mdText
                }
                Write-OutputResult -Data $idxRes -AsJson ([bool]$parsed.Switches['Json'])
                break
            }

            default { Fail "DF_UNKNOWN_TASK_SUBCOMMAND:$sub" }
        }
        break
    }

    'kb' {
        $kbSub = if ($rest.Count -gt 0) { ([string]$rest[0]).Trim().ToLowerInvariant() } else { 'check' }
        $kbSubRest = @(if ($rest.Count -gt 1) { $rest[1..($rest.Count - 1)] })
        if ($kbSub -in @('capabilities', 'ingest')) {
            Import-Module (Join-Path $PSScriptRoot 'lib/KbIngest.psm1') -Global -Force
            switch ($kbSub) {
                'capabilities' {
                    $parsed = Parse-CliTokens -Tokens $kbSubRest -SwitchFlags @('Json')
                    if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                    $caps = Get-KbIngestCapabilities
                    Write-OutputResult -Data $caps -AsJson ([bool]$parsed.Switches['Json'])
                    break
                }
                'ingest' {
                    $parsed = Parse-CliTokens -Tokens $kbSubRest -SwitchFlags @('DryRun', 'Json') -ValueFlags @('Path', 'Title', 'Scope', 'Author', 'Runtime', 'ProjectRoot')
                    if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                    if (-not $parsed.Values.Contains('Path')) { Fail 'DF_KB_INGEST_PATH_REQUIRED' }
                    $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                    $iArgs = @{
                        ProjectRoot = $ctx.ProjectRoot
                        Path        = [string]$parsed.Values['Path']
                    }
                    if ($parsed.Values.Contains('Title')) { $iArgs['Title'] = [string]$parsed.Values['Title'] }
                    if ($parsed.Values.Contains('Scope')) { $iArgs['Scope'] = [string]$parsed.Values['Scope'] }
                    if ($parsed.Values.Contains('Author')) { $iArgs['Author'] = [string]$parsed.Values['Author'] }
                    if ($parsed.Values.Contains('Runtime')) { $iArgs['Runtime'] = [string]$parsed.Values['Runtime'] }
                    if ($parsed.Switches['DryRun']) { $iArgs['DryRun'] = $true }
                    $res = Invoke-KbSafeIngest @iArgs
                    Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                    break
                }
            }
            break
        }
        if ($kbSub -in @('index', 'recall', 'graph', 'reflect', 'accept', 'capture', 'promote', 'inbox')) {
            Import-Module (Join-Path $PSScriptRoot 'lib/KbIndex.psm1') -Force
            switch ($kbSub) {
                'capture' {
                    $parsed = Parse-CliTokens -Tokens $kbSubRest -SwitchFlags @('Json') -ValueFlags @('Title', 'Text', 'Source', 'Scope', 'Author', 'Runtime', 'ProjectRoot')
                    if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                    foreach ($req in @('Title', 'Text', 'Source', 'Scope', 'Author', 'Runtime')) {
                        if (-not $parsed.Values.Contains($req)) { Fail "DF_KB_CAPTURE_MISSING:$req" }
                    }
                    $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                    $res = Invoke-KbCaptureDraft `
                        -ProjectRoot $ctx.ProjectRoot `
                        -Title ([string]$parsed.Values['Title']) `
                        -Text ([string]$parsed.Values['Text']) `
                        -Source ([string]$parsed.Values['Source']) `
                        -Scope ([string]$parsed.Values['Scope']) `
                        -Author ([string]$parsed.Values['Author']) `
                        -Runtime ([string]$parsed.Values['Runtime'])
                    Write-OutputResult -Data $res -AsJson $true
                    break
                }
                'index' {
                    $parsed = Parse-CliTokens -Tokens $kbSubRest -SwitchFlags @('Json') -ValueFlags @('ProjectRoot', 'IndexPath')
                    if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                    $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                    $idxArgs = @{ ProjectRoot = $ctx.ProjectRoot }
                    if ($parsed.Values.Contains('IndexPath')) { $idxArgs['IndexPath'] = [string]$parsed.Values['IndexPath'] }
                    $res = Build-KbIndex @idxArgs
                    Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                    break
                }
                'recall' {
                    $parsed = Parse-CliTokens -Tokens $kbSubRest -SwitchFlags @('AllowRestricted', 'IncludeWithdrawn', 'IncludeDrafts', 'IncludeShared', 'Json') -ValueFlags @('Query', 'SharedRoot', 'AsOf', 'CallerProjectId', 'CallerRole', 'EntityId', 'Limit', 'MaxOutputBytes', 'ProjectRoot', 'IndexPath')
                    if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                    if (-not $parsed.Values.Contains('Query')) { Fail 'DF_KB_QUERY_REQUIRED' }
                    $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                    $sArgs = @{
                        ProjectRoot = $ctx.ProjectRoot
                        Query       = [string]$parsed.Values['Query']
                    }
                    if ($parsed.Values.Contains('AsOf')) { $sArgs['AsOf'] = [string]$parsed.Values['AsOf'] }
                    if ($parsed.Values.Contains('CallerProjectId')) { $sArgs['CallerProjectId'] = [string]$parsed.Values['CallerProjectId'] }
                    if ($parsed.Values.Contains('CallerRole')) { $sArgs['CallerRole'] = [string]$parsed.Values['CallerRole'] }
                    if ($parsed.Values.Contains('EntityId')) { $sArgs['EntityId'] = [string]$parsed.Values['EntityId'] }
                    if ($parsed.Values.Contains('Limit')) { $sArgs['Limit'] = [int]$parsed.Values['Limit'] }
                    if ($parsed.Values.Contains('MaxOutputBytes')) { $sArgs['MaxOutputBytes'] = [int]$parsed.Values['MaxOutputBytes'] }
                    if ($parsed.Values.Contains('IndexPath')) { $sArgs['IndexPath'] = [string]$parsed.Values['IndexPath'] }
                    if ($parsed.Switches['AllowRestricted']) { $sArgs['AllowRestricted'] = $true }
                    if ($parsed.Switches['IncludeWithdrawn']) { $sArgs['IncludeWithdrawn'] = $true }
                    if ($parsed.Switches['IncludeDrafts']) { $sArgs['IncludeDrafts'] = $true }
                    if ($parsed.Switches['IncludeShared'] -or $parsed.Values.Contains('SharedRoot')) {
                        if ($parsed.Switches['IncludeShared']) { $sArgs['IncludeShared'] = $true }
                        if ($parsed.Values.Contains('SharedRoot')) { $sArgs['SharedRoot'] = [string]$parsed.Values['SharedRoot'] }
                        $res = Search-KbFederated @sArgs
                    } else {
                        $res = Search-KbIndex @sArgs
                    }
                    Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                    break
                }
                'graph' {
                    $parsed = Parse-CliTokens -Tokens $kbSubRest -SwitchFlags @('AllowRestricted', 'Json') -ValueFlags @('EntityId', 'AsOf', 'CallerProjectId', 'CallerRole', 'MaxDepth', 'Hops', 'MaxPaths', 'ProjectRoot', 'IndexPath')
                    if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                    if (-not $parsed.Values.Contains('EntityId')) { Fail 'DF_KB_ENTITY_REQUIRED' }
                    $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                    $gArgs = @{
                        ProjectRoot = $ctx.ProjectRoot
                        EntityId    = [string]$parsed.Values['EntityId']
                    }
                    if ($parsed.Values.Contains('AsOf')) { $gArgs['AsOf'] = [string]$parsed.Values['AsOf'] }
                    if ($parsed.Values.Contains('CallerProjectId')) { $gArgs['CallerProjectId'] = [string]$parsed.Values['CallerProjectId'] }
                    if ($parsed.Values.Contains('CallerRole')) { $gArgs['CallerRole'] = [string]$parsed.Values['CallerRole'] }
                    if ($parsed.Values.Contains('MaxDepth')) {
                        $gArgs['MaxDepth'] = [int]$parsed.Values['MaxDepth']
                    } elseif ($parsed.Values.Contains('Hops')) {
                        $gArgs['MaxDepth'] = [int]$parsed.Values['Hops']
                    }
                    if ($parsed.Values.Contains('MaxPaths')) { $gArgs['MaxPaths'] = [int]$parsed.Values['MaxPaths'] }
                    if ($parsed.Values.Contains('IndexPath')) { $gArgs['IndexPath'] = [string]$parsed.Values['IndexPath'] }
                    if ($parsed.Switches['AllowRestricted']) { $gArgs['AllowRestricted'] = $true }
                    $res = Get-KbGraphWalk @gArgs
                    Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                    break
                }
                'reflect' {
                    $parsed = Parse-CliTokens -Tokens $kbSubRest -SwitchFlags @('AllowRestricted', 'Json') -ValueFlags @('AsOf', 'CallerProjectId', 'CallerRole', 'MaxBytes', 'ProjectRoot', 'IndexPath')
                    if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                    $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                    $rArgs = @{ ProjectRoot = $ctx.ProjectRoot }
                    if ($parsed.Values.Contains('AsOf')) { $rArgs['AsOf'] = [string]$parsed.Values['AsOf'] }
                    if ($parsed.Values.Contains('CallerProjectId')) { $rArgs['CallerProjectId'] = [string]$parsed.Values['CallerProjectId'] }
                    if ($parsed.Values.Contains('CallerRole')) { $rArgs['CallerRole'] = [string]$parsed.Values['CallerRole'] }
                    if ($parsed.Values.Contains('MaxBytes')) { $rArgs['MaxBytes'] = [int]$parsed.Values['MaxBytes'] }
                    if ($parsed.Values.Contains('IndexPath')) { $rArgs['IndexPath'] = [string]$parsed.Values['IndexPath'] }
                    if ($parsed.Switches['AllowRestricted']) { $rArgs['AllowRestricted'] = $true }
                    $res = Build-KbMentalModel @rArgs
                    Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                    break
                }
                'accept' {
                    $parsed = Parse-CliTokens -Tokens $kbSubRest -SwitchFlags @('Json') -ValueFlags @('DraftId', 'RecordId', 'Kind', 'Supersedes', 'Classification', 'Scope', 'Audience', 'ValidFrom', 'ProjectRoot', 'IndexPath')
                    if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                    foreach ($req in @('DraftId', 'RecordId')) {
                        if (-not $parsed.Values.Contains($req)) { Fail "DF_KB_ACCEPT_MISSING:$req" }
                    }
                    $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                    $aArgs = @{
                        ProjectRoot = $ctx.ProjectRoot
                        DraftId     = [string]$parsed.Values['DraftId']
                        RecordId    = [string]$parsed.Values['RecordId']
                    }
                    if ($parsed.Values.Contains('Kind')) { $aArgs['Kind'] = [string]$parsed.Values['Kind'] }
                    if ($parsed.Values.Contains('Supersedes')) { $aArgs['Supersedes'] = [string]$parsed.Values['Supersedes'] }
                    if ($parsed.Values.Contains('Classification')) { $aArgs['Classification'] = [string]$parsed.Values['Classification'] }
                    if ($parsed.Values.Contains('Scope')) { $aArgs['Scope'] = [string]$parsed.Values['Scope'] }
                    if ($parsed.Values.Contains('Audience')) {
                        $aArgs['Audience'] = @(([string]$parsed.Values['Audience']).Split(',') | ForEach-Object { $_.Trim() } | Where-Object { $_ })
                    }
                    if ($parsed.Values.Contains('ValidFrom')) { $aArgs['ValidFrom'] = [string]$parsed.Values['ValidFrom'] }
                    if ($parsed.Values.Contains('IndexPath')) { $aArgs['IndexPath'] = [string]$parsed.Values['IndexPath'] }
                    $res = Invoke-KbAcceptDraft @aArgs
                    Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                    break
                }
                'promote' {
                    $parsed = Parse-CliTokens -Tokens $kbSubRest -SwitchFlags @('DryRun', 'Json') -ValueFlags @('RecordId', 'SharedRoot', 'Author', 'Audience', 'ProjectRoot')
                    if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                    if (-not $parsed.Values.Contains('RecordId')) { Fail 'DF_KB_PROMOTE_RECORD_REQUIRED' }
                    $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                    $pArgs = @{
                        ProjectRoot = $ctx.ProjectRoot
                        RecordId    = [string]$parsed.Values['RecordId']
                    }
                    if ($parsed.Values.Contains('SharedRoot')) { $pArgs['SharedRoot'] = [string]$parsed.Values['SharedRoot'] }
                    if ($parsed.Values.Contains('Author')) { $pArgs['Author'] = [string]$parsed.Values['Author'] }
                    if ($parsed.Values.Contains('Audience')) { $pArgs['Audience'] = [string]$parsed.Values['Audience'] }
                    if ($parsed.Switches['DryRun']) { $pArgs['DryRun'] = $true }
                    $res = Invoke-KbPromoteProposal @pArgs
                    Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                    break
                }
                'inbox' {
                    $inboxAct = if ($kbSubRest.Count -gt 0 -and -not ([string]$kbSubRest[0]).StartsWith('-', [StringComparison]::Ordinal)) {
                        ([string]$kbSubRest[0]).Trim().ToLowerInvariant()
                    } else { 'list' }
                    $inboxTokens = if ($kbSubRest.Count -gt 0 -and -not ([string]$kbSubRest[0]).StartsWith('-', [StringComparison]::Ordinal)) {
                        @(if ($kbSubRest.Count -gt 1) { $kbSubRest[1..($kbSubRest.Count - 1)] })
                    } else { @($kbSubRest) }
                    switch ($inboxAct) {
                        'list' {
                            $parsed = Parse-CliTokens -Tokens $inboxTokens -SwitchFlags @('Json') -ValueFlags @('ProjectRoot')
                            if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                            $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                            $res = Get-KbInboxItems -ProjectRoot $ctx.ProjectRoot
                            Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                            break
                        }
                        'show' {
                            $parsed = Parse-CliTokens -Tokens $inboxTokens -SwitchFlags @('Json') -ValueFlags @('DraftId', 'ProjectRoot')
                            if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                            if (-not $parsed.Values.Contains('DraftId')) { Fail 'DF_KB_INBOX_MISSING:DraftId' }
                            $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                            $res = Get-KbInboxItem -ProjectRoot $ctx.ProjectRoot -DraftId ([string]$parsed.Values['DraftId'])
                            Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                            break
                        }
                        'validate' {
                            $parsed = Parse-CliTokens -Tokens $inboxTokens -SwitchFlags @('Strict', 'Json') -ValueFlags @('DraftId', 'ProjectRoot')
                            if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                            $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                            if ($parsed.Values.Contains('DraftId')) {
                                $res = Test-KbInboxItem -ProjectRoot $ctx.ProjectRoot -DraftId ([string]$parsed.Values['DraftId'])
                                Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                                if ($parsed.Switches['Strict'] -and -not $res.valid) { Fail 'DF_KB_INBOX_INVALID' }
                            } else {
                                $listing = Get-KbInboxItems -ProjectRoot $ctx.ProjectRoot
                                $valResults = [Collections.Generic.List[object]]::new()
                                $invalidCount = 0
                                foreach ($it in $listing.items) {
                                    $v = Test-KbInboxItem -ProjectRoot $ctx.ProjectRoot -DraftId $it.draftId
                                    $valResults.Add($v)
                                    if (-not $v.valid) { $invalidCount++ }
                                }
                                $overallStatus = if ($invalidCount -eq 0 -and $listing.incompletePartCount -eq 0) { 'pass' } else { 'fail' }
                                $res = [pscustomobject][ordered]@{
                                    status              = $overallStatus
                                    checkedCount        = $valResults.Count
                                    invalidCount        = $invalidCount
                                    incompletePartCount = $listing.incompletePartCount
                                    incompleteParts     = $listing.incompleteParts
                                    results             = @($valResults)
                                }
                                Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                                if ($parsed.Switches['Strict'] -and $overallStatus -ceq 'fail') { Fail 'DF_KB_INBOX_INVALID' }
                            }
                            break
                        }
                        'reject' {
                            $parsed = Parse-CliTokens -Tokens $inboxTokens -SwitchFlags @('Json') -ValueFlags @('DraftId', 'Reason', 'ProjectRoot')
                            if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                            foreach ($req in @('DraftId', 'Reason')) {
                                if (-not $parsed.Values.Contains($req)) { Fail "DF_KB_INBOX_MISSING:$req" }
                            }
                            $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                            $res = Invoke-KbInboxReject -ProjectRoot $ctx.ProjectRoot -DraftId ([string]$parsed.Values['DraftId']) -Reason ([string]$parsed.Values['Reason'])
                            Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                            break
                        }
                        default { Fail "DF_UNKNOWN_KB_INBOX_ACTION:$inboxAct" }
                    }
                    break
                }
            }
            break
        }
        $hasProjectRoot = $false
        foreach ($tok in $rest) {
            if ($tok -is [string] -and $tok -ieq '-ProjectRoot') { $hasProjectRoot = $true; break }
        }
        $kbArgs = @($rest)
        if (-not $hasProjectRoot) {
            $ctx = Resolve-ProjectContext $null
            $kbArgs += @('-ProjectRoot', $ctx.ProjectRoot)
        }
        $kbScript = Join-Path $PSScriptRoot 'kb.ps1'
        if ($kbSub -ceq 'doctor') {
            $kbWorkRoot = if ($hasProjectRoot) {
                $prIdx = -1
                for ($ki = 0; $ki -lt $kbArgs.Count; $ki++) {
                    if ($kbArgs[$ki] -is [string] -and $kbArgs[$ki] -ieq '-ProjectRoot') { $prIdx = $ki; break }
                }
                if ($prIdx -ge 0 -and ($prIdx + 1) -lt $kbArgs.Count) { [string]$kbArgs[$prIdx + 1] } else { $PSScriptRoot }
            } else { $ctx.ProjectRoot }
            $rawDoc = Invoke-PwshScript -ScriptPath $kbScript -ScriptArgs $kbArgs -WorkingDirectory $kbWorkRoot
            if ($rawDoc.ExitCode -ne 0) {
                if (-not [string]::IsNullOrWhiteSpace($rawDoc.StdErr)) { [Console]::Error.Write($rawDoc.StdErr) }
                exit $rawDoc.ExitCode
            }
            $docObj = $rawDoc.StdOut | ConvertFrom-Json -AsHashtable
            Import-Module (Join-Path $PSScriptRoot 'lib/KbIndex.psm1') -Force
            $sharedRootPath = Resolve-KbSharedRoot -ProjectRoot $kbWorkRoot
            $sharedAvailable = $false
            $sharedIntegrity = 'not_configured'
            $sharedRecords = 0
            $sharedProjectId = $null
            if (-not [string]::IsNullOrWhiteSpace($sharedRootPath)) {
                $sharedAvailable = $true
                $shChk = Invoke-PwshScript -ScriptPath $kbScript -ScriptArgs @('check', '-ProjectRoot', $sharedRootPath) -WorkingDirectory $sharedRootPath
                if ($shChk.ExitCode -eq 0) {
                    try {
                        $shObj = $shChk.StdOut | ConvertFrom-Json
                        $sharedIntegrity = [string]$shObj.result.integrity
                        $sharedRecords = [int]$shObj.result.records
                        $sharedProjectId = [string]$shObj.result.projectId
                    } catch {
                        $sharedIntegrity = 'error'
                    }
                } else {
                    $sharedIntegrity = 'unavailable'
                }
            }
            $docObj['result']['federation'] = [ordered]@{
                engine          = 'KbIndex.psm1'
                recallSupported = $true
                promoteSupported = $true
                sharedRoot      = $sharedRootPath
                sharedAvailable = $sharedAvailable
                sharedIntegrity = $sharedIntegrity
                sharedRecords   = $sharedRecords
                sharedProjectId = $sharedProjectId
            }
            $outJson = (($docObj | ConvertTo-Json -Depth 12) -replace "`r`n", "`n").TrimEnd() + "`n"
            Write-Utf8Stdout $outJson
            break
        }
        & (Get-Process -Id $PID).Path -NoLogo -NoProfile -NonInteractive -File $kbScript @kbArgs
        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
        break
    }

    'gate' {
        $parsed = Parse-CliTokens -Tokens $rest -SwitchFlags @('Quick', 'Full', 'PushSize', 'Spec', 'SpecConverge', 'Intake', 'Contract', 'Lifecycle', 'Oracle', 'AgenticSbom', 'Capabilities', 'HighTrust', 'Design', 'RequireEvidenceReports', 'Strict', 'Json') -ValueFlags @('ProjectRoot', 'BaseRef', 'PushRange', 'MaxBlobBytes', 'MaxTotalBytes', 'SpecPath', 'TraceabilityPath', 'AcceptanceDir', 'AssumptionsPath', 'ProtocolPath', 'QuestionsPath', 'GlossaryPath', 'ContractPath', 'RiskProfile', 'StatePath', 'TargetState', 'TargetPaths', 'TrustedApprovalKeysPath', 'EvidenceDir', 'SarifOutPath')
        if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
        $modeCount = @($parsed.Switches['Quick'], $parsed.Switches['Full'], $parsed.Switches['PushSize'], $parsed.Switches['Spec'], $parsed.Switches['SpecConverge'], $parsed.Switches['Intake'], $parsed.Switches['Contract'], $parsed.Switches['Lifecycle'], $parsed.Switches['Oracle'], $parsed.Switches['AgenticSbom'], $parsed.Switches['Capabilities'], $parsed.Switches['HighTrust'], $parsed.Switches['Design'] | Where-Object { $_ }).Count
        if ($modeCount -gt 1) { Fail 'DF_GATE_CONFLICTING_MODES' }
        $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
        if (-not $parsed.Switches['Capabilities']) { Assert-NotBareAdminRoot $ctx }
        if ($parsed.Switches['Full']) {
            $candidateQg = Join-Path $ctx.ProjectRoot 'scripts/quality-gate.ps1'
            $qgPath = if ([IO.File]::Exists($candidateQg)) { $candidateQg } else { Join-Path $PSScriptRoot 'quality-gate.ps1' }
            Push-Location -LiteralPath $ctx.ProjectRoot
            try {
                & (Get-Process -Id $PID).Path -NoLogo -NoProfile -NonInteractive -File $qgPath
                if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
            } finally {
                Pop-Location
            }
        } elseif ($parsed.Switches['PushSize']) {
            $psArgs = @{ RepositoryRoot = $ctx.ProjectRoot }
            if ($parsed.Values.Contains('BaseRef')) { $psArgs['BaseRef'] = Assert-SafeGitRef -RefValue ([string]$parsed.Values['BaseRef']) -ErrorCode 'DF_INVALID_BASEREF' }
            if ($parsed.Values.Contains('PushRange')) { $psArgs['PushRange'] = [string]$parsed.Values['PushRange'] }
            if ($parsed.Values.Contains('MaxBlobBytes')) { $psArgs['MaxBlobBytes'] = [long]$parsed.Values['MaxBlobBytes'] }
            if ($parsed.Values.Contains('MaxTotalBytes')) { $psArgs['MaxTotalBytes'] = [long]$parsed.Values['MaxTotalBytes'] }
            if ($parsed.Switches['Json']) { $psArgs['Json'] = $true }
            & (Join-Path $PSScriptRoot 'verify-push-size.ps1') @psArgs
            if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
        } elseif ($parsed.Switches['Spec']) {
            Import-Module (Join-Path $PSScriptRoot 'lib/SpecEngine.psm1') -Force
            $spArgs = @{ ProjectRoot = $ctx.ProjectRoot }
            if ($parsed.Values.Contains('SpecPath')) { $spArgs['SpecPath'] = [string]$parsed.Values['SpecPath'] }
            if ($parsed.Values.Contains('TraceabilityPath')) { $spArgs['TraceabilityPath'] = [string]$parsed.Values['TraceabilityPath'] }
            if ($parsed.Values.Contains('AcceptanceDir')) { $spArgs['AcceptanceDir'] = [string]$parsed.Values['AcceptanceDir'] }
            if ($parsed.Values.Contains('AssumptionsPath')) { $spArgs['AssumptionsPath'] = [string]$parsed.Values['AssumptionsPath'] }
            if ($parsed.Values.Contains('RiskProfile')) { $spArgs['RiskProfile'] = [string]$parsed.Values['RiskProfile'] }
            if ($parsed.Switches['Strict']) { $spArgs['Strict'] = $true }
            $spRes = Invoke-DfSpecLint @spArgs
            Write-OutputResult -Data $spRes -AsJson ([bool]$parsed.Switches['Json'])
            if ($spRes.status -ceq 'fail') { Fail 'DF_SPEC_LINT_FAILED' }
        } elseif ($parsed.Switches['SpecConverge']) {
            Import-Module (Join-Path $PSScriptRoot 'lib/SpecEngine.psm1') -Force
            $cvArgs = @{ ProjectRoot = $ctx.ProjectRoot }
            if ($parsed.Values.Contains('SpecPath')) { $cvArgs['SpecPath'] = [string]$parsed.Values['SpecPath'] }
            if ($parsed.Values.Contains('TraceabilityPath')) { $cvArgs['TraceabilityPath'] = [string]$parsed.Values['TraceabilityPath'] }
            if ($parsed.Values.Contains('AcceptanceDir')) { $cvArgs['AcceptanceDir'] = [string]$parsed.Values['AcceptanceDir'] }
            if ($parsed.Values.Contains('BaseRef')) { $cvArgs['BaseRef'] = Assert-SafeGitRef -RefValue ([string]$parsed.Values['BaseRef']) -ErrorCode 'DF_INVALID_BASEREF' }
            if ($parsed.Values.Contains('EvidenceDir')) { $cvArgs['EvidenceDir'] = [string]$parsed.Values['EvidenceDir'] }
            if ($parsed.Switches['RequireEvidenceReports']) { $cvArgs['RequireEvidenceReports'] = $true }
            if ($parsed.Switches['Strict']) { $cvArgs['Strict'] = $true }
            $cvRes = Invoke-DfSpecConverge @cvArgs
            Write-OutputResult -Data $cvRes -AsJson ([bool]$parsed.Switches['Json'])
            if ($cvRes.status -ceq 'fail' -or ($parsed.Switches['Strict'] -and $cvRes.status -ceq 'drift')) { Fail 'DF_SPEC_CONVERGE_FAILED' }
        } elseif ($parsed.Switches['Intake']) {
            Import-Module (Join-Path $PSScriptRoot 'lib/SpecEngine.psm1') -Force
            $inArgs = @{ ProjectRoot = $ctx.ProjectRoot }
            if ($parsed.Values.Contains('ProtocolPath')) { $inArgs['ProtocolPath'] = [string]$parsed.Values['ProtocolPath'] }
            if ($parsed.Values.Contains('QuestionsPath')) { $inArgs['QuestionsPath'] = [string]$parsed.Values['QuestionsPath'] }
            if ($parsed.Values.Contains('AssumptionsPath')) { $inArgs['AssumptionsPath'] = [string]$parsed.Values['AssumptionsPath'] }
            if ($parsed.Values.Contains('GlossaryPath')) { $inArgs['GlossaryPath'] = [string]$parsed.Values['GlossaryPath'] }
            if ($parsed.Values.Contains('RiskProfile')) { $inArgs['RiskProfile'] = [string]$parsed.Values['RiskProfile'] }
            if ($parsed.Switches['Strict']) { $inArgs['Strict'] = $true }
            $inRes = Invoke-DfIntakeAudit @inArgs
            Write-OutputResult -Data $inRes -AsJson ([bool]$parsed.Switches['Json'])
            if ($inRes.status -ceq 'fail') { Fail 'DF_INTAKE_AUDIT_FAILED' }
        } elseif ($parsed.Switches['Contract']) {
            Import-Module (Join-Path $PSScriptRoot 'lib/SpecEngine.psm1') -Force
            $ctArgs = @{ ProjectRoot = $ctx.ProjectRoot }
            if ($parsed.Values.Contains('ContractPath')) { $ctArgs['ContractPath'] = [string]$parsed.Values['ContractPath'] }
            if ($parsed.Switches['Strict']) { $ctArgs['Strict'] = $true }
            $ctRes = Invoke-DfContractAudit @ctArgs
            Write-OutputResult -Data $ctRes -AsJson ([bool]$parsed.Switches['Json'])
            if ($ctRes.status -ceq 'fail') { Fail 'DF_CONTRACT_AUDIT_FAILED' }
        } elseif ($parsed.Switches['Lifecycle']) {
            Import-Module (Join-Path $PSScriptRoot 'lib/SpecEngine.psm1') -Force
            $lcArgs = @{ ProjectRoot = $ctx.ProjectRoot }
            if ($parsed.Values.Contains('StatePath')) { $lcArgs['StatePath'] = [string]$parsed.Values['StatePath'] }
            if ($parsed.Values.Contains('TargetState')) { $lcArgs['TargetState'] = [string]$parsed.Values['TargetState'] }
            if ($parsed.Values.Contains('TrustedApprovalKeysPath')) { $lcArgs['TrustedApprovalKeysPath'] = [string]$parsed.Values['TrustedApprovalKeysPath'] }
            $lcRes = Get-DfLifecycleStatus @lcArgs
            Write-OutputResult -Data $lcRes -AsJson ([bool]$parsed.Switches['Json'])
            if ($lcRes.status -ceq 'fail') { Fail 'DF_LIFECYCLE_CHECK_FAILED' }
        } elseif ($parsed.Switches['Oracle']) {
            Import-Module (Join-Path $PSScriptRoot 'lib/StudioWorkflow.psm1') -Force
            $orArgs = @{ ProjectRoot = $ctx.ProjectRoot }
            if ($parsed.Values.Contains('TargetPaths') -and -not [string]::IsNullOrWhiteSpace([string]$parsed.Values['TargetPaths'])) {
                $orArgs['TargetPaths'] = @(([string]$parsed.Values['TargetPaths']).Split(',') | ForEach-Object { $_.Trim() } | Where-Object { $_ })
            }
            if ($parsed.Switches['Strict']) { $orArgs['Strict'] = $true }
            $orRes = Invoke-DfTestOracleAudit @orArgs
            Write-OutputResult -Data $orRes -AsJson ([bool]$parsed.Switches['Json'])
            if ($orRes.status -ceq 'fail' -or ($parsed.Switches['Strict'] -and $orRes.status -ceq 'NOT_COVERED')) { Fail 'DF_ORACLE_AUDIT_FAILED' }
        } elseif ($parsed.Switches['AgenticSbom']) {
            Import-Module (Join-Path $PSScriptRoot 'lib/StudioWorkflow.psm1') -Force
            $asRes = Get-DfAgenticSbom -ProjectRoot $ctx.ProjectRoot
            Write-OutputResult -Data $asRes -AsJson ([bool]$parsed.Switches['Json'])
        } elseif ($parsed.Switches['Capabilities']) {
            Import-Module (Join-Path $PSScriptRoot 'lib/StudioWorkflow.psm1') -Force
            $capRes = Get-DfCapabilityRegistry -ProjectRoot $ctx.ProjectRoot
            Write-OutputResult -Data $capRes -AsJson ([bool]$parsed.Switches['Json'])
        } elseif ($parsed.Switches['HighTrust']) {
            Import-Module (Join-Path $PSScriptRoot 'lib/StudioWorkflow.psm1') -Force
            $htArgs = @{ RepositoryRoot = $ctx.ProjectRoot }
            if ($parsed.Values.Contains('BaseRef')) { $htArgs['BaseRef'] = Assert-SafeGitRef -RefValue ([string]$parsed.Values['BaseRef']) -ErrorCode 'DF_INVALID_BASEREF' }
            $htRes = Test-DfHighTrustChange @htArgs
            Write-OutputResult -Data $htRes -AsJson ([bool]$parsed.Switches['Json'])
        } elseif ($parsed.Switches['Design']) {
            Import-Module (Join-Path $PSScriptRoot 'lib/DesignEngine.psm1') -Force
            $dsArgs = @{
                ControlPlaneRoot = (Split-Path -Parent $PSScriptRoot)
                ProjectRoot      = $ctx.ProjectRoot
            }
            if ($parsed.Switches['Strict']) { $dsArgs['Strict'] = $true }
            if ($parsed.Values.Contains('SarifOutPath')) { $dsArgs['SarifOutPath'] = [string]$parsed.Values['SarifOutPath'] }
            $dsRes = Invoke-DfDesignAudit @dsArgs
            Write-OutputResult -Data $dsRes -AsJson ([bool]$parsed.Switches['Json'])
            if ($dsRes.status -ceq 'fail') { Fail 'DF_DESIGN_GATE_FAILED' }
        } else {
            $sw = [Diagnostics.Stopwatch]::StartNew()
            $scanDirs = @('scripts', 'tests') | ForEach-Object { Join-Path $ctx.ProjectRoot $_ } | Where-Object { Test-Path -LiteralPath $_ -PathType Container }
            $psFiles = if ($scanDirs) { @(Get-ChildItem -LiteralPath $scanDirs -Filter '*.ps*' -Recurse -File) } else { @() }
            foreach ($file in $psFiles) {
                $tokens = $null
                $errors = $null
                $null = [Management.Automation.Language.Parser]::ParseFile($file.FullName, [ref]$tokens, [ref]$errors)
                if ($errors.Count -gt 0) { Fail ("DF_SYNTAX_ERROR:" + $file.Name) }
            }

            $jsonCount = 0
            $jsonTargets = [Collections.Generic.List[IO.FileInfo]]::new()
            $cfgDir = Join-Path $ctx.ProjectRoot 'config'
            if (Test-Path -LiteralPath $cfgDir -PathType Container) {
                foreach ($jf in @(Get-ChildItem -LiteralPath $cfgDir -Filter '*.json' -Recurse -File)) { $jsonTargets.Add($jf) }
            }
            foreach ($relJson in @('rules/policy-lock.json', 'knowledge/catalog.json')) {
                $pJson = Join-Path $ctx.ProjectRoot $relJson
                if (Test-Path -LiteralPath $pJson -PathType Leaf) { $jsonTargets.Add([IO.FileInfo]::new($pJson)) }
            }
            foreach ($jf in $jsonTargets) {
                try { $null = [IO.File]::ReadAllText($jf.FullName, $utf8) | ConvertFrom-Json -Depth 32; $jsonCount++ }
                catch { Fail ("DF_JSON_ERROR:" + $jf.Name) }
            }

            $kbRes = Invoke-PwshScript -ScriptPath (Join-Path $PSScriptRoot 'kb.ps1') -ScriptArgs @('check', '-ProjectRoot', $ctx.ProjectRoot) -WorkingDirectory $ctx.ProjectRoot
            $kbData = if ($kbRes.ExitCode -eq 0) { try { $kbRes.StdOut | ConvertFrom-Json } catch { $null } } else { $null }
            if ($kbRes.ExitCode -ne 0 -or $null -eq $kbData -or $kbData.result.integrity -cne 'pass') {
                Fail ("DF_KB_CHECK_FAILED:" + $kbRes.StdErr.Trim())
            }

            $mcpRes = Invoke-PwshScript -ScriptPath $PSCommandPath -ScriptArgs @('mcp', 'smoke', '-ProjectRoot', $ctx.ProjectRoot, '-Json') -WorkingDirectory $ctx.ProjectRoot
            $mcpData = if ($mcpRes.ExitCode -eq 0) { try { $mcpRes.StdOut | ConvertFrom-Json } catch { $null } } else { $null }
            if ($mcpRes.ExitCode -ne 0 -or $null -eq $mcpData -or $mcpData.status -cne 'pass') {
                Fail ("DF_MCP_SMOKE_FAILED:" + $mcpRes.StdErr.Trim())
            }
            $sw.Stop()

            $summary = [ordered]@{
                mode        = 'quick'
                status      = 'pass'
                parsedFiles = $psFiles.Count
                parsedJson  = $jsonCount
                kbCheck     = 'pass'
                mcpSmoke    = 'pass'
                mcpTools    = [int]$mcpData.toolCount
                elapsedMs   = [int][Math]::Round($sw.Elapsed.TotalMilliseconds)
            }
            Write-OutputResult -Data $summary -AsJson ([bool]$parsed.Switches['Json'])
        }
        break
    }

    'spec' {
        if ($rest.Count -lt 1) { Fail 'DF_SPEC_SUBCOMMAND_REQUIRED' }
        $sub = ([string]$rest[0]).Trim().ToLowerInvariant()
        $subRest = @(if ($rest.Count -gt 1) { $rest[1..($rest.Count - 1)] })
        Import-Module (Join-Path $PSScriptRoot 'lib/SpecEngine.psm1') -Force

        switch ($sub) {
            'lint' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Strict', 'Json') -ValueFlags @('ProjectRoot', 'SpecPath', 'TraceabilityPath', 'AcceptanceDir', 'AssumptionsPath', 'RiskProfile')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                $spArgs = @{ ProjectRoot = $ctx.ProjectRoot }
                if ($parsed.Values.Contains('SpecPath')) { $spArgs['SpecPath'] = [string]$parsed.Values['SpecPath'] }
                if ($parsed.Values.Contains('TraceabilityPath')) { $spArgs['TraceabilityPath'] = [string]$parsed.Values['TraceabilityPath'] }
                if ($parsed.Values.Contains('AcceptanceDir')) { $spArgs['AcceptanceDir'] = [string]$parsed.Values['AcceptanceDir'] }
                if ($parsed.Values.Contains('AssumptionsPath')) { $spArgs['AssumptionsPath'] = [string]$parsed.Values['AssumptionsPath'] }
                if ($parsed.Values.Contains('RiskProfile')) { $spArgs['RiskProfile'] = [string]$parsed.Values['RiskProfile'] }
                if ($parsed.Switches['Strict']) { $spArgs['Strict'] = $true }
                $spRes = Invoke-DfSpecLint @spArgs
                Write-OutputResult -Data $spRes -AsJson ([bool]$parsed.Switches['Json'])
                if ($spRes.status -ceq 'fail') { Fail 'DF_SPEC_LINT_FAILED' }
                break
            }
            'converge' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Strict', 'RequireEvidenceReports', 'Json') -ValueFlags @('ProjectRoot', 'SpecPath', 'TraceabilityPath', 'AcceptanceDir', 'BaseRef', 'EvidenceDir')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                $cvArgs = @{ ProjectRoot = $ctx.ProjectRoot }
                if ($parsed.Values.Contains('SpecPath')) { $cvArgs['SpecPath'] = [string]$parsed.Values['SpecPath'] }
                if ($parsed.Values.Contains('TraceabilityPath')) { $cvArgs['TraceabilityPath'] = [string]$parsed.Values['TraceabilityPath'] }
                if ($parsed.Values.Contains('AcceptanceDir')) { $cvArgs['AcceptanceDir'] = [string]$parsed.Values['AcceptanceDir'] }
                if ($parsed.Values.Contains('BaseRef')) { $cvArgs['BaseRef'] = Assert-SafeGitRef -RefValue ([string]$parsed.Values['BaseRef']) -ErrorCode 'DF_INVALID_BASEREF' }
                if ($parsed.Values.Contains('EvidenceDir')) { $cvArgs['EvidenceDir'] = [string]$parsed.Values['EvidenceDir'] }
                if ($parsed.Switches['RequireEvidenceReports']) { $cvArgs['RequireEvidenceReports'] = $true }
                if ($parsed.Switches['Strict']) { $cvArgs['Strict'] = $true }
                $cvRes = Invoke-DfSpecConverge @cvArgs
                Write-OutputResult -Data $cvRes -AsJson ([bool]$parsed.Switches['Json'])
                if ($cvRes.status -ceq 'fail' -or ($parsed.Switches['Strict'] -and $cvRes.status -ceq 'drift')) { Fail 'DF_SPEC_CONVERGE_FAILED' }
                break
            }
            'scaffold-tests' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('DryRun', 'Force', 'Json') -ValueFlags @('ProjectRoot', 'Stack', 'AcceptanceDir', 'OutDir')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                if (-not $parsed.Values.Contains('Stack') -or [string]::IsNullOrWhiteSpace([string]$parsed.Values['Stack'])) { Fail 'DF_SPEC_STACK_REQUIRED' }
                $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                $scArgs = @{
                    ProjectRoot = $ctx.ProjectRoot
                    Stack       = [string]$parsed.Values['Stack']
                }
                if ($parsed.Values.Contains('AcceptanceDir')) { $scArgs['AcceptanceDir'] = [string]$parsed.Values['AcceptanceDir'] }
                if ($parsed.Values.Contains('OutDir')) { $scArgs['OutDir'] = [string]$parsed.Values['OutDir'] }
                if ($parsed.Switches['DryRun']) { $scArgs['DryRun'] = $true }
                if ($parsed.Switches['Force']) { $scArgs['Force'] = $true }
                $scRes = New-DfGherkinTestScaffold @scArgs
                Write-OutputResult -Data $scRes -AsJson ([bool]$parsed.Switches['Json'])
                break
            }
            'context-pack' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Json') -ValueFlags @('ProjectRoot', 'BudgetTokens', 'TaskId', 'ItemsPath', 'ItemsJson', 'OutPath')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                $budget = 16000
                if ($parsed.Values.Contains('BudgetTokens')) {
                    $parsedBudget = 0
                    if (-not [int]::TryParse([string]$parsed.Values['BudgetTokens'], [ref]$parsedBudget) -or $parsedBudget -le 0) {
                        Fail 'DF_SPEC_INVALID_BUDGET_TOKENS'
                    }
                    $budget = $parsedBudget
                }
                $items = @()
                if ($parsed.Values.Contains('ItemsPath')) {
                    $rawItemsJson = Get-Content -LiteralPath ([string]$parsed.Values['ItemsPath']) -Raw -Encoding utf8
                    $items = @($rawItemsJson | ConvertFrom-Json)
                } elseif ($parsed.Values.Contains('ItemsJson')) {
                    $items = @(([string]$parsed.Values['ItemsJson']) | ConvertFrom-Json)
                } else {
                    $defaultItems = [Collections.Generic.List[object]]::new()
                    foreach ($rel in @('rules/RULES.md', 'spec/spec.md', 'AGENTS.md')) {
                        $cand = Join-Path $ctx.ProjectRoot $rel
                        if (Test-Path -LiteralPath $cand -PathType Leaf) {
                            $len = (Get-Item -LiteralPath $cand).Length
                            $cat = if ($rel.StartsWith('rules/')) { 'rules' } elseif ($rel.StartsWith('spec/')) { 'spec' } else { 'other' }
                            $defaultItems.Add([ordered]@{ path = $rel; category = $cat; tokens = [Math]::Max(1, [int][Math]::Ceiling($len / 4.0)) })
                        }
                    }
                    $items = @($defaultItems)
                }
                $cpArgs = @{
                    ProjectRoot  = $ctx.ProjectRoot
                    BudgetTokens = $budget
                    Items        = $items
                }
                if ($parsed.Values.Contains('TaskId')) { $cpArgs['TaskId'] = [string]$parsed.Values['TaskId'] }
                if ($parsed.Values.Contains('OutPath')) { $cpArgs['OutPath'] = [string]$parsed.Values['OutPath'] }
                $cpRes = New-DfContextBudgetManifest @cpArgs
                Write-OutputResult -Data $cpRes -AsJson ([bool]$parsed.Switches['Json'])
                if ($cpRes.status -ceq 'blocked') { Fail 'DF_BLOCKED_CONTEXT' }
                break
            }
            default { Fail "DF_UNKNOWN_SPEC_SUBCOMMAND:$sub" }
        }
        break
    }

    'pr' {
        if ($rest.Count -lt 1) { Fail 'DF_PR_SUBCOMMAND_REQUIRED' }
        $sub = ([string]$rest[0]).Trim().ToLowerInvariant()
        $subRest = @(if ($rest.Count -gt 1) { $rest[1..($rest.Count - 1)] })
        $ctx = Resolve-ProjectContext $null
        $repoCfg = Read-JsonIfExists (Join-Path $ctx.ProjectRoot 'config/github/repository.json')
        $repoSlug = if ($repoCfg) { [string]$repoCfg.repository } else { Fail 'DF_REPOSITORY_POLICY_MISSING' }

        switch ($sub) {
            'status' {
                $parsed = Parse-CliTokens -Tokens $subRest -ValueFlags @('Number')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                if ($parsed.Values.Contains('Number')) {
                    [int]$prNum = 0
                    if (-not [int]::TryParse([string]$parsed.Values['Number'], [ref]$prNum) -or $prNum -le 0) {
                        Fail 'DF_INVALID_PR_NUMBER'
                    }
                    & gh pr checks $prNum -R $repoSlug
                } else {
                    & gh pr list -R $repoSlug --state open --limit 50
                }
                if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
                break
            }
            'preflight' {
                $parsed = Parse-CliTokens -Tokens $subRest -ValueFlags @('Number', 'HeadSha', 'BaseSha', 'MergeResultSha', 'RunId')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                foreach ($req in @('Number', 'HeadSha', 'BaseSha', 'MergeResultSha', 'RunId')) {
                    if (-not $parsed.Values.Contains($req)) { Fail "DF_PREFLIGHT_MISSING:$req" }
                }
                & (Join-Path $PSScriptRoot 'github/check-squash-preflight.ps1') `
                    -Number ([int]$parsed.Values['Number']) `
                    -HeadSha ([string]$parsed.Values['HeadSha']) `
                    -BaseSha ([string]$parsed.Values['BaseSha']) `
                    -MergeResultSha ([string]$parsed.Values['MergeResultSha']) `
                    -RunId ([string]$parsed.Values['RunId'])
                if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
                break
            }
            'safeguards' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Json') -ValueFlags @('ProjectRoot')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                $projCtx = if ($parsed.Values.Contains('ProjectRoot')) { Resolve-ProjectContext $parsed.Values['ProjectRoot'] } else { $ctx }
                $projRoot = $projCtx.ProjectRoot
                $emRes = Invoke-CleanGit -WorkingDirectory $projRoot -Arguments @('config', '--get', 'user.email')
                $nmRes = Invoke-CleanGit -WorkingDirectory $projRoot -Arguments @('config', '--get', 'user.name')
                $gitEmail = if ($emRes.ExitCode -eq 0) { ($emRes.StdOut -split "`r?`n" | Select-Object -First 1) } else { $null }
                $gitName = if ($nmRes.ExitCode -eq 0) { ($nmRes.StdOut -split "`r?`n" | Select-Object -First 1) } else { $null }
                $noreplyConfigured = (-not [string]::IsNullOrWhiteSpace($gitEmail) -and ($gitEmail.Trim() -match '@users\.noreply\.github\.com\z'))
                $pushSizeWired = (Test-Path -LiteralPath (Join-Path $projRoot 'scripts/verify-push-size.ps1') -PathType Leaf) -and
                    (Test-Path -LiteralPath (Join-Path $projRoot '.githooks/pre-push') -PathType Leaf) -and
                    (Test-Path -LiteralPath (Join-Path $projRoot '.github/workflows/quality-gate.yml') -PathType Leaf)
                $policyLockIntact = (Test-Path -LiteralPath (Join-Path $projRoot 'rules/policy-lock.json') -PathType Leaf)
                $wfGuidePath = Join-Path $projRoot 'docs/github-workflow.md'
                $noAppTrustDoc = (Test-Path -LiteralPath $wfGuidePath -PathType Leaf) -and ([IO.File]::ReadAllText($wfGuidePath, $utf8).Contains('корнем доверия'))
                $ghAvailable = $null -ne (Get-Command gh -CommandType Application -ErrorAction SilentlyContinue)
                $ghLogin = $null
                $ghLoginMatches = $false
                $publicProfileEmailHidden = $false
                $githubEmailApiScope = if ($ghAvailable) { 'unchecked' } else { 'gh_unavailable' }
                $emailListCount = $null
                $allEmailsVerified = $null
                $rulesetCount = $null
                if ($ghAvailable) {
                    try {
                        $uJson = & gh api --hostname github.com user 2>$null
                        if ($LASTEXITCODE -eq 0 -and -not [string]::IsNullOrWhiteSpace(($uJson -join ''))) {
                            $uObj = ($uJson -join "`n") | ConvertFrom-Json
                            $ghLogin = [string]$uObj.login
                            $ghLoginMatches = ($ghLogin -ceq [string]$repoCfg.commitIdentity.login)
                            $publicProfileEmailHidden = ($null -eq $uObj.email -or [string]::IsNullOrWhiteSpace([string]$uObj.email))
                        }
                    } catch {}
                    try {
                        $emJson = & gh api --hostname github.com user/emails 2>$null
                        if ($LASTEXITCODE -eq 0 -and -not [string]::IsNullOrWhiteSpace(($emJson -join ''))) {
                            $emList = @((($emJson -join "`n") | ConvertFrom-Json))
                            $githubEmailApiScope = 'granted'
                            $emailListCount = $emList.Count
                            $allEmailsVerified = (@($emList | Where-Object { -not $_.verified }).Count -eq 0)
                        } else {
                            $githubEmailApiScope = 'not_granted_to_token'
                        }
                    } catch {
                        $githubEmailApiScope = 'not_granted_to_token'
                    }
                    try {
                        $rsJson = & gh api "repos/$repoSlug/rulesets" 2>$null
                        if ($LASTEXITCODE -eq 0 -and -not [string]::IsNullOrWhiteSpace(($rsJson -join ''))) {
                            $rsList = @((($rsJson -join "`n") | ConvertFrom-Json))
                            $rulesetCount = $rsList.Count
                        }
                    } catch {}
                }
                Import-Module (Join-Path $PSScriptRoot 'lib/StudioWorkflow.psm1') -Force
                Import-Module (Join-Path $PSScriptRoot 'lib/DfMcp.psm1') -Force
                $htSafeguard = Test-DfHighTrustChange -RepositoryRoot $projRoot
                $mcpPinSafeguard = Get-McpToolCatalogPin
                $safeguardsPassed = ($noreplyConfigured -and $pushSizeWired -and $policyLockIntact -and $noAppTrustDoc)
                $sgReport = [ordered]@{
                    schemaVersion   = 1
                    command         = 'pr safeguards'
                    status          = if ($safeguardsPassed) { 'pass' } else { 'warn' }
                    repository      = $repoSlug
                    account         = [ordered]@{
                        gitUserName            = if ($gitName) { $gitName.Trim() } else { $null }
                        noreplyEmailConfigured = $noreplyConfigured
                        expectedLogin          = [string]$repoCfg.commitIdentity.login
                        githubLogin            = $ghLogin
                        accountMatchesPolicy   = $ghLoginMatches
                    }
                    emailSafeguards = [ordered]@{
                        noreplyDomainEnforced     = $noreplyConfigured
                        publicProfileEmailHidden  = $publicProfileEmailHidden
                        githubEmailApiScope       = $githubEmailApiScope
                        emailListCount            = $emailListCount
                        allEmailsVerified         = $allEmailsVerified
                    }
                    mergeSafeguards = [ordered]@{
                        pushSizeGateWired         = $pushSizeWired
                        policyLockIntact          = $policyLockIntact
                        noAppTrustRootDocumented  = $noAppTrustDoc
                        squashOnlyConfigured      = ((@($repoCfg.mergeMethods) -join ',') -ceq 'squash')
                        activeRulesetCount        = $rulesetCount
                    }
                    highTrustChange = $htSafeguard
                    mcpCatalogPin   = [ordered]@{
                        toolCount     = $mcpPinSafeguard.toolCount
                        catalogSha256 = $mcpPinSafeguard.catalogSha256
                    }
                }
                Write-OutputResult -Data $sgReport -AsJson ([bool]$parsed.Switches['Json'])
                break
            }
            default { Fail "DF_UNKNOWN_PR_SUBCOMMAND:$sub" }
        }
        break
    }

    'viewer' {
        if ($rest.Count -lt 1) { Fail 'DF_VIEWER_SUBCOMMAND_REQUIRED' }
        $sub = ([string]$rest[0]).Trim().ToLowerInvariant()
        $subRest = @(if ($rest.Count -gt 1) { $rest[1..($rest.Count - 1)] })

        switch ($sub) {
            'start' {
                $parsed = Parse-CliTokens -Tokens $subRest -ValueFlags @('RegistryPath', 'Port')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                if (-not $parsed.Values.Contains('RegistryPath')) { Fail 'DF_VIEWER_REGISTRY_REQUIRED' }
                $port = if ($parsed.Values.Contains('Port')) { [int]$parsed.Values['Port'] } else { 8765 }
                & (Join-Path $PSScriptRoot 'project-viewer.ps1') -RegistryPath ([string]$parsed.Values['RegistryPath']) -Port $port
                if ((Test-Path Variable:LASTEXITCODE) -and $LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
                break
            }
            'sync' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Apply') -ValueFlags @('RegistryPath', 'ProjectRoot')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                if (-not $parsed.Values.Contains('RegistryPath')) { Fail 'DF_VIEWER_REGISTRY_REQUIRED' }
                $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                $repoCfg = Read-JsonIfExists (Join-Path $ctx.ProjectRoot 'config/github/repository.json')
                if ($null -eq $repoCfg) { Fail 'DF_REPOSITORY_POLICY_MISSING' }
                $regFile = Get-Item -LiteralPath ([string]$parsed.Values['RegistryPath']) -Force
                $reg = [IO.File]::ReadAllText($regFile.FullName, $utf8) | ConvertFrom-Json -AsHashtable
                $applyMode = [bool]$parsed.Switches['Apply']
                foreach ($p in $reg.projects) {
                    if ($p.ContainsKey('historyPath') -and -not [string]::IsNullOrWhiteSpace($p.historyPath)) {
                        $hp = [IO.Path]::GetFullPath($p.historyPath, $regFile.DirectoryName)
                        & (Join-Path $PSScriptRoot 'sync-project-merge-history.ps1') -HistoryPath $hp -Repository ([string]$repoCfg.repository) -ProjectId ([string]$p.id) -Apply:$applyMode
                        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
                    }
                    if ($p.ContainsKey('telemetryPath') -and -not [string]::IsNullOrWhiteSpace($p.telemetryPath)) {
                        $tp = [IO.Path]::GetFullPath($p.telemetryPath, $regFile.DirectoryName)
                        & (Join-Path $PSScriptRoot 'sync-project-ci-telemetry.ps1') -TelemetryPath $tp -Repository ([string]$repoCfg.repository) -ProjectId ([string]$p.id) -Apply:$applyMode
                        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
                    }
                }
                break
            }
            default { Fail "DF_UNKNOWN_VIEWER_SUBCOMMAND:$sub" }
        }
        break
    }

    'mcp' {
        if ($rest.Count -lt 1) { Fail 'DF_MCP_SUBCOMMAND_REQUIRED' }
        $sub = ([string]$rest[0]).Trim().ToLowerInvariant()
        $subRest = @(if ($rest.Count -gt 1) { $rest[1..($rest.Count - 1)] })
        switch ($sub) {
            'start' {
                $parsed = Parse-CliTokens -Tokens $subRest -ValueFlags @('ProjectRoot', 'IndexPath', 'AuditLogPath', 'CallerProjectId', 'CallerRole')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                $mcpArgs = @{ ProjectRoot = $ctx.ProjectRoot }
                if ($parsed.Values.Contains('IndexPath')) { $mcpArgs['IndexPath'] = [string]$parsed.Values['IndexPath'] }
                if ($parsed.Values.Contains('AuditLogPath')) { $mcpArgs['AuditLogPath'] = [string]$parsed.Values['AuditLogPath'] }
                if ($parsed.Values.Contains('CallerProjectId')) { $mcpArgs['CallerProjectId'] = [string]$parsed.Values['CallerProjectId'] }
                if ($parsed.Values.Contains('CallerRole')) { $mcpArgs['CallerRole'] = [string]$parsed.Values['CallerRole'] }
                & (Join-Path $PSScriptRoot 'df-mcp.ps1') @mcpArgs
                if ((Test-Path Variable:LASTEXITCODE) -and $LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
                break
            }
            'manifest' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Json') -ValueFlags @('ProjectRoot')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                $mcpEntry = (Join-Path $ctx.ProjectRoot 'scripts/df-mcp.ps1')
                $manifest = [ordered]@{
                    mcpServers = [ordered]@{
                        'df-studio' = [ordered]@{
                            command = 'pwsh'
                            args    = @('-NoLogo', '-NoProfile', '-NonInteractive', '-File', $mcpEntry, '-ProjectRoot', $ctx.ProjectRoot)
                        }
                    }
                }
                Write-OutputResult -Data $manifest -AsJson $true
                break
            }
            'smoke' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Json') -ValueFlags @('ProjectRoot')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                $mcpScript = Join-Path $PSScriptRoot 'df-mcp.ps1'
                $pwshExe = (Get-Process -Id $PID).Path
                Import-Module (Join-Path $PSScriptRoot 'lib/TempGuard.psm1') -ErrorAction Stop
                $smoke = New-DfOwnedTempDirectory -Prefix 'df-mcp-smoke'
                $smokeRoot = $smoke.Payload
                $sw = [Diagnostics.Stopwatch]::StartNew()
                $operationError = $null
                try {
                    $idxPath = Join-Path $smokeRoot 'kb.sqlite'
                    $audPath = Join-Path $smokeRoot 'mcp-audit.jsonl'
                    $psi = [Diagnostics.ProcessStartInfo]::new($pwshExe)
                    $psi.UseShellExecute = $false
                    $psi.RedirectStandardInput = $true
                    $psi.RedirectStandardOutput = $true
                    $psi.RedirectStandardError = $true
                    $psi.StandardOutputEncoding = $utf8
                    $psi.StandardErrorEncoding = $utf8
                    foreach ($k in @($psi.Environment.Keys)) {
                        if ($k.StartsWith('GIT_', [StringComparison]::OrdinalIgnoreCase)) { $null = $psi.Environment.Remove($k) }
                    }
                    $psi.Environment['GCM_INTERACTIVE'] = 'never'
                    foreach ($arg in @('-NoLogo', '-NoProfile', '-NonInteractive', '-File', $mcpScript, '-ProjectRoot', $ctx.ProjectRoot, '-IndexPath', $idxPath, '-AuditLogPath', $audPath)) {
                        $psi.ArgumentList.Add($arg)
                    }
                    $proc = [Diagnostics.Process]::Start($psi)
                    try {
                        $outTask = $proc.StandardOutput.ReadToEndAsync()
                        $errTask = $proc.StandardError.ReadToEndAsync()
                        $reqLines = @(
                            '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26"}}',
                            '{"jsonrpc":"2.0","method":"notifications/initialized"}',
                            '{"jsonrpc":"2.0","id":2,"method":"tools/list"}',
                            '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"project_brief","arguments":{}}}'
                        )
                        $writer = [IO.StreamWriter]::new($proc.StandardInput.BaseStream, $utf8)
                        foreach ($rl in $reqLines) { $writer.WriteLine($rl) }
                        $writer.Flush()
                        $writer.Dispose()
                        if (-not $proc.WaitForExit(30000)) {
                            try { if (-not $proc.HasExited) { $proc.Kill($true) } } catch {}
                            Fail 'DF_MCP_SMOKE_TIMEOUT'
                        }
                        $stdout = $outTask.GetAwaiter().GetResult()
                        $stderr = $errTask.GetAwaiter().GetResult()
                        $exitCode = $proc.ExitCode
                    } finally {
                        if (-not $proc.HasExited) { try { $proc.Kill($true) } catch {} }
                        $proc.Dispose()
                    }
                    $sw.Stop()
                    $replies = @($stdout.TrimEnd("`r", "`n") -split "`r?`n" | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
                    if ($exitCode -ne 0 -or -not [string]::IsNullOrWhiteSpace($stderr) -or $replies.Count -ne 3) {
                        Fail ("DF_MCP_SMOKE_FAILED:exit=$exitCode;replies=$($replies.Count)")
                    }
                    $initReply = $replies[0] | ConvertFrom-Json
                    $listReply = $replies[1] | ConvertFrom-Json
                    $briefReply = $replies[2] | ConvertFrom-Json
                    $toolNames = @($listReply.result.tools | ForEach-Object name)
                    if ($initReply.result.serverInfo.name -cne 'df-mcp' -or $briefReply.result.isError) {
                        Fail 'DF_MCP_SMOKE_PROTOCOL_MISMATCH'
                    }
                    $smokePayload = [ordered]@{
                        status          = 'pass'
                        serverName      = [string]$initReply.result.serverInfo.name
                        serverVersion   = [string]$initReply.result.serverInfo.version
                        protocolVersion = [string]$initReply.result.protocolVersion
                        toolCount       = $toolNames.Count
                        tools           = $toolNames
                        latencyMs       = [int][Math]::Round($sw.Elapsed.TotalMilliseconds)
                    }
                } catch {
                    $operationError = $_
                    throw
                } finally {
                    Remove-DfOwnedTempDirectory -Directory $smoke -PrimaryError $operationError
                }
                Write-OutputResult -Data $smokePayload -AsJson ([bool]$parsed.Switches['Json'])
                break
            }
            default { Fail "DF_UNKNOWN_MCP_SUBCOMMAND:$sub" }
        }
        break
    }

    'agents' {
        if ($rest.Count -lt 1) { Fail 'DF_AGENTS_SUBCOMMAND_REQUIRED' }
        $sub = ([string]$rest[0]).Trim().ToLowerInvariant()
        $subRest = @(if ($rest.Count -gt 1) { $rest[1..($rest.Count - 1)] })
        if ($sub -cne 'sync') { Fail "DF_UNKNOWN_AGENTS_SUBCOMMAND:$sub" }
        Import-Module (Join-Path $PSScriptRoot 'lib/DfMcp.psm1') -Force
        $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('DryRun', 'Json', 'IncludeHeadless') -ValueFlags @('ProjectRoot', 'OutDir')
        if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
        $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
        $syncArgs = @{ ProjectRoot = $ctx.ProjectRoot }
        if ($parsed.Values.Contains('OutDir')) { $syncArgs['OutDir'] = [string]$parsed.Values['OutDir'] }
        if ($parsed.Switches['DryRun']) { $syncArgs['DryRun'] = $true }
        if ($parsed.Switches['IncludeHeadless']) { $syncArgs['IncludeHeadless'] = $true }
        $res = Invoke-DfAgentsSync @syncArgs
        Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
        break
    }

    'new' {
        Import-Module (Join-Path $PSScriptRoot 'lib/ProjectFactory.psm1') -Force
        $parsed = Parse-CliTokens -Tokens $rest -SwitchFlags @('ListProfiles', 'ClientContour', 'DryRun', 'Json') -ValueFlags @('Name', 'Destination', 'Profiles', 'Tier', 'RiskProfile', 'NdaLevel', 'CiMode', 'ClientName', 'GitAuthorName', 'GitAuthorEmail', 'ProjectRoot', 'StartDate', 'PlannedTasks', 'PlannedHours', 'HoursPerDay', 'WorkDaysPerWeek', 'RateRub', 'PlannedAiUsd', 'RiskBufferPct', 'IdentityMode', 'PaletteMode', 'DesignArchetype')
        if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
        $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
        if ($parsed.Switches['ListProfiles']) {
            $listRes = Get-DfProjectProfiles -ControlPlaneRoot $ctx.ProjectRoot
            Write-OutputResult -Data $listRes -AsJson ([bool]$parsed.Switches['Json'])
            break
        }
        foreach ($req in @('Name', 'Destination', 'Profiles')) {
            if (-not $parsed.Values.Contains($req)) { Fail "DF_NEW_MISSING:$req" }
        }
        $profList = @(([string]$parsed.Values['Profiles']).Split(',') | ForEach-Object { $_.Trim() } | Where-Object { $_ })
        $newArgs = @{
            ControlPlaneRoot = $ctx.ProjectRoot
            Name             = [string]$parsed.Values['Name']
            Destination      = [string]$parsed.Values['Destination']
            Profiles         = $profList
        }
        if ($parsed.Values.Contains('Tier')) { $newArgs['Tier'] = [string]$parsed.Values['Tier'] }
        if ($parsed.Values.Contains('RiskProfile')) { $newArgs['RiskProfile'] = [string]$parsed.Values['RiskProfile'] }
        if ($parsed.Values.Contains('NdaLevel')) { $newArgs['NdaLevel'] = [string]$parsed.Values['NdaLevel'] }
        if ($parsed.Values.Contains('CiMode')) { $newArgs['CiMode'] = [string]$parsed.Values['CiMode'] }
        if ($parsed.Values.Contains('ClientName')) { $newArgs['ClientName'] = [string]$parsed.Values['ClientName'] }
        if ($parsed.Values.Contains('IdentityMode')) { $newArgs['IdentityMode'] = [string]$parsed.Values['IdentityMode'] }
        if ($parsed.Values.Contains('PaletteMode')) { $newArgs['PaletteMode'] = [string]$parsed.Values['PaletteMode'] }
        if ($parsed.Values.Contains('DesignArchetype')) { $newArgs['DesignArchetype'] = [string]$parsed.Values['DesignArchetype'] }
        if ($parsed.Values.Contains('GitAuthorName')) { $newArgs['GitAuthorName'] = [string]$parsed.Values['GitAuthorName'] }
        if ($parsed.Values.Contains('GitAuthorEmail')) { $newArgs['GitAuthorEmail'] = [string]$parsed.Values['GitAuthorEmail'] }
        if ($parsed.Values.Contains('StartDate')) { $newArgs['StartDate'] = [string]$parsed.Values['StartDate'] }
        try {
            if ($parsed.Values.Contains('PlannedTasks')) { $newArgs['PlannedTasks'] = [int]$parsed.Values['PlannedTasks'] }
            if ($parsed.Values.Contains('PlannedHours')) { $newArgs['PlannedHours'] = [double]$parsed.Values['PlannedHours'] }
            if ($parsed.Values.Contains('HoursPerDay')) { $newArgs['HoursPerDay'] = [double]$parsed.Values['HoursPerDay'] }
            if ($parsed.Values.Contains('WorkDaysPerWeek')) { $newArgs['WorkDaysPerWeek'] = [int]$parsed.Values['WorkDaysPerWeek'] }
            if ($parsed.Values.Contains('RateRub')) { $newArgs['RateRub'] = [double]$parsed.Values['RateRub'] }
            if ($parsed.Values.Contains('PlannedAiUsd')) { $newArgs['PlannedAiUsd'] = [double]$parsed.Values['PlannedAiUsd'] }
            if ($parsed.Values.Contains('RiskBufferPct')) { $newArgs['RiskBufferPct'] = [double]$parsed.Values['RiskBufferPct'] }
        } catch {
            Fail 'FACTORY_INVALID_PLAN_PARAM'
        }
        if ($parsed.Switches['ClientContour']) { $newArgs['ClientContour'] = $true }
        if ($parsed.Switches['DryRun']) { $newArgs['DryRun'] = $true }
        $newRes = New-DfProject @newArgs
        Write-OutputResult -Data $newRes -AsJson ([bool]$parsed.Switches['Json'])
        break
    }

    'handover' {
        Import-Module (Join-Path $PSScriptRoot 'lib/ProjectHandover.psm1') -Force
        $parsed = Parse-CliTokens -Tokens $rest `
            -SwitchFlags @('DryRun', 'SkipSbom', 'IncludeUat', 'IncludeReleaseNotes', 'IncludeRetiredChecklist', 'CleanRoomVerify', 'RequireSbom', 'RequireUat', 'RequireRunbooks', 'ClientContour', 'VerifyClaims', 'TrackedOnly', 'AllowUntracked', 'RequirePinnedKey', 'RequireSignedApprovals', 'Json') `
            -ValueFlags @('ProjectRoot', 'OutDir', 'MaxFileBytes', 'SigningKeyPath', 'Signer', 'DeliveryMode', 'VerifyArchive', 'PublicKeyPath', 'ClaimsJsonPath', 'ArchivePath', 'CommitSha', 'Allowlist', 'ExpectedKeyFingerprint', 'PolicyManifestPath', 'G9ApprovalPath', 'G10ApprovalPath', 'TrustedApprovalKeysPath')
        if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
        if ($parsed.Switches['VerifyClaims']) {
            if (-not $parsed.Values.Contains('ClaimsJsonPath')) { Fail 'DF_HANDOVER_MISSING:ClaimsJsonPath' }
            try {
                $rawClaims = Get-Content -LiteralPath ([string]$parsed.Values['ClaimsJsonPath']) -Raw -Encoding utf8 |
                    ConvertFrom-Json -AsHashtable -DateKind String -NoEnumerate
            } catch {
                Fail 'DF_HANDOVER_CLAIMS_INVALID_JSON'
            }
            if ($rawClaims -isnot [System.Collections.IDictionary]) { Fail 'DF_HANDOVER_CLAIMS_INVALID_JSON' }
            $claimArgs = @{ Strict = $true }
            foreach ($key in @('schemaVersion', 'expectedCommitSha', 'reportedCommitSha', 'testedPackageSha256',
                'artifactPackageSha256', 'requiredCheckIds', 'checks', 'openDefects', 'waivers',
                'g7Merged', 'releaseAuthorizedG9', 'customerAcceptedG10')) {
                if ($rawClaims.Contains($key)) {
                    if ($key -cin @('requiredCheckIds', 'checks', 'openDefects', 'waivers') -and $rawClaims[$key] -isnot [array]) {
                        Fail "DF_HANDOVER_CLAIMS_INVALID_ARRAY:$key"
                    }
                    $claimArgs[$key] = $rawClaims[$key]
                }
            }
            if ($parsed.Switches['ClientContour'] -or ($rawClaims['clientContour'] -is [bool] -and $rawClaims['clientContour'])) {
                $claimArgs['ClientContour'] = $true
            }
            if ($parsed.Values.Contains('ArchivePath') -and $parsed.Values.Contains('VerifyArchive')) {
                Fail 'DF_HANDOVER_CLAIMS_MULTIPLE_ARCHIVES'
            }
            foreach ($archiveFlag in @('ArchivePath', 'VerifyArchive')) {
                if ($parsed.Values.Contains($archiveFlag)) { $claimArgs['ArchivePath'] = $parsed.Values[$archiveFlag] }
            }
            foreach ($extraClaimPath in @('PolicyManifestPath', 'G9ApprovalPath', 'G10ApprovalPath', 'TrustedApprovalKeysPath')) {
                if ($parsed.Values.Contains($extraClaimPath)) { $claimArgs[$extraClaimPath] = [string]$parsed.Values[$extraClaimPath] }
            }
            if ($parsed.Switches['RequireSignedApprovals']) { $claimArgs['RequireSignedApprovals'] = $true }

            $cRes = Test-DfDeliveryClaimsGuard @claimArgs
            Write-OutputResult -Data $cRes -AsJson ([bool]$parsed.Switches['Json'])
            if ($cRes.status -ceq 'fail') { Fail 'DF_HANDOVER_CLAIMS_FAILED' }
            break
        }
        if ($parsed.Values.Contains('ArchivePath')) { Fail 'DF_HANDOVER_ARCHIVE_PATH_REQUIRES_VERIFY_CLAIMS' }
        if ($parsed.Values.Contains('VerifyArchive')) {
            $crArgs = @{ ArchivePath = [string]$parsed.Values['VerifyArchive'] }
            if ($parsed.Values.Contains('PublicKeyPath')) { $crArgs['PublicKeyPath'] = [string]$parsed.Values['PublicKeyPath'] }
            if ($parsed.Values.Contains('ExpectedKeyFingerprint')) { $crArgs['ExpectedKeyFingerprint'] = [string]$parsed.Values['ExpectedKeyFingerprint'] }
            if ($parsed.Switches['RequirePinnedKey']) { $crArgs['RequirePinnedKey'] = $true }
            if ($parsed.Values.Contains('DeliveryMode')) { $crArgs['DeliveryMode'] = [string]$parsed.Values['DeliveryMode'] }
            if ($parsed.Switches['RequireSbom']) { $crArgs['RequireSbom'] = $true }
            if ($parsed.Switches['RequireUat']) { $crArgs['RequireUat'] = $true }
            if ($parsed.Switches['RequireRunbooks']) { $crArgs['RequireRunbooks'] = $true }
            $res = Test-DfCleanRoomHandover @crArgs
            Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
            if ($res.status -ceq 'fail') { Fail 'DF_HANDOVER_CLEANROOM_FAILED' }
            break
        }
        if (-not $parsed.Values.Contains('OutDir')) { Fail 'DF_HANDOVER_MISSING:OutDir' }
        $srcRoot = if ($parsed.Values.Contains('ProjectRoot')) { [string]$parsed.Values['ProjectRoot'] } else { (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path }
        $handoverArgs = @{
            ProjectRoot = $srcRoot
            OutDir      = [string]$parsed.Values['OutDir']
        }
        if ($parsed.Values.Contains('MaxFileBytes')) { $handoverArgs['MaxFileBytes'] = [int]$parsed.Values['MaxFileBytes'] }
        if ($parsed.Values.Contains('SigningKeyPath')) { $handoverArgs['SigningKeyPath'] = [string]$parsed.Values['SigningKeyPath'] }
        if ($parsed.Values.Contains('Signer')) { $handoverArgs['Signer'] = [string]$parsed.Values['Signer'] }
        if ($parsed.Values.Contains('DeliveryMode')) { $handoverArgs['DeliveryMode'] = [string]$parsed.Values['DeliveryMode'] }
        if ($parsed.Values.Contains('CommitSha')) { $handoverArgs['CommitSha'] = [string]$parsed.Values['CommitSha'] }
        if ($parsed.Switches['TrackedOnly']) { $handoverArgs['TrackedOnly'] = $true }
        if ($parsed.Switches['AllowUntracked']) { $handoverArgs['AllowUntracked'] = $true }
        if ($parsed.Values.Contains('Allowlist') -and -not [string]::IsNullOrWhiteSpace([string]$parsed.Values['Allowlist'])) {
            $handoverArgs['Allowlist'] = @(([string]$parsed.Values['Allowlist']).Split(',') | ForEach-Object { $_.Trim() } | Where-Object { $_ })
        }
        if ($parsed.Switches['IncludeUat']) { $handoverArgs['IncludeUat'] = $true }
        if ($parsed.Switches['IncludeReleaseNotes']) { $handoverArgs['IncludeReleaseNotes'] = $true }
        if ($parsed.Switches['IncludeRetiredChecklist']) { $handoverArgs['IncludeRetiredChecklist'] = $true }
        if ($parsed.Switches['CleanRoomVerify']) { $handoverArgs['CleanRoomVerify'] = $true }
        if ($parsed.Switches['ClientContour']) { $handoverArgs['ClientContour'] = $true }
        if ($parsed.Switches['SkipSbom']) { $handoverArgs['SkipSbom'] = $true }
        if ($parsed.Switches['DryRun']) { $handoverArgs['DryRun'] = $true }
        $res = Export-DfHandoverPack @handoverArgs
        Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
        break
    }

    'backup' {
        if ($rest.Count -lt 1) { Fail 'DF_BACKUP_SUBCOMMAND_REQUIRED' }
        $sub = ([string]$rest[0]).Trim().ToLowerInvariant()
        $subRest = @(if ($rest.Count -gt 1) { $rest[1..($rest.Count - 1)] })
        Import-Module (Join-Path $PSScriptRoot 'lib/StudioBackup.psm1') -Force
        Import-Module (Join-Path $PSScriptRoot 'lib/StudioSigning.psm1') -Force
        switch ($sub) {
            'run' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('DryRun', 'IncludeInbox', 'Json') -ValueFlags @('ProjectRoot', 'OutDir', 'ExtraPaths', 'SigningKeyPath', 'Signer')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                if (-not $parsed.Values.Contains('OutDir')) { Fail 'DF_BACKUP_MISSING:OutDir' }
                $srcRoot = if ($parsed.Values.Contains('ProjectRoot')) { [string]$parsed.Values['ProjectRoot'] } else { (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path }
                $bakArgs = @{
                    ProjectRoot = $srcRoot
                    OutDir      = [string]$parsed.Values['OutDir']
                }
                if ($parsed.Values.Contains('ExtraPaths') -and -not [string]::IsNullOrWhiteSpace([string]$parsed.Values['ExtraPaths'])) {
                    $bakArgs['ExtraPaths'] = @(([string]$parsed.Values['ExtraPaths']).Split(',') | ForEach-Object { $_.Trim() } | Where-Object { $_ })
                }
                if ($parsed.Values.Contains('SigningKeyPath')) { $bakArgs['SigningKeyPath'] = [string]$parsed.Values['SigningKeyPath'] }
                if ($parsed.Values.Contains('Signer')) { $bakArgs['Signer'] = [string]$parsed.Values['Signer'] }
                if ($parsed.Switches['IncludeInbox']) { $bakArgs['IncludeInbox'] = $true }
                if ($parsed.Switches['DryRun']) { $bakArgs['DryRun'] = $true }
                $res = Invoke-DfBackupRun @bakArgs
                Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                break
            }
            'drill' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('RequirePinnedKey', 'Json') -ValueFlags @('ProjectRoot', 'ArchivePath', 'PublicKeyPath', 'ExpectedKeyFingerprint', 'TempRoot')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                $srcRoot = if ($parsed.Values.Contains('ProjectRoot')) { [string]$parsed.Values['ProjectRoot'] } else { (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path }
                $drillArgs = @{ ProjectRoot = $srcRoot }
                if ($parsed.Values.Contains('ArchivePath')) { $drillArgs['ArchivePath'] = [string]$parsed.Values['ArchivePath'] }
                if ($parsed.Values.Contains('PublicKeyPath')) { $drillArgs['PublicKeyPath'] = [string]$parsed.Values['PublicKeyPath'] }
                if ($parsed.Values.Contains('ExpectedKeyFingerprint')) { $drillArgs['ExpectedKeyFingerprint'] = [string]$parsed.Values['ExpectedKeyFingerprint'] }
                if ($parsed.Switches['RequirePinnedKey']) { $drillArgs['RequirePinnedKey'] = $true }
                if ($parsed.Values.Contains('TempRoot')) { $drillArgs['TempRoot'] = [string]$parsed.Values['TempRoot'] }
                $res = Test-DfBackupRestoreDrill @drillArgs
                Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                break
            }
            'verify' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('RequirePinnedKey', 'Json') -ValueFlags @('ArchivePath', 'PublicKeyPath', 'ExpectedKeyFingerprint')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                if (-not $parsed.Values.Contains('ArchivePath')) { Fail 'DF_BACKUP_MISSING:ArchivePath' }
                $verArgs = @{ ArchivePath = [string]$parsed.Values['ArchivePath'] }
                if ($parsed.Values.Contains('PublicKeyPath')) { $verArgs['PublicKeyPath'] = [string]$parsed.Values['PublicKeyPath'] }
                if ($parsed.Values.Contains('ExpectedKeyFingerprint')) { $verArgs['ExpectedKeyFingerprint'] = [string]$parsed.Values['ExpectedKeyFingerprint'] }
                if ($parsed.Switches['RequirePinnedKey']) { $verArgs['RequirePinnedKey'] = $true }
                $res = Test-DfBackupArchive @verArgs
                Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                break
            }
            'restore' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('AllowMissingSidecar', 'Force', 'AllowDeleteExtraneous', 'KeepPrevious', 'DryRun', 'RequirePinnedKey', 'Json') -ValueFlags @('ArchivePath', 'OutDir', 'PublicKeyPath', 'ExpectedKeyFingerprint')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                foreach ($req in @('ArchivePath', 'OutDir')) {
                    if (-not $parsed.Values.Contains($req)) { Fail "DF_BACKUP_MISSING:$req" }
                }
                $restArgs = @{
                    ArchivePath = [string]$parsed.Values['ArchivePath']
                    OutDir      = [string]$parsed.Values['OutDir']
                }
                if ($parsed.Values.Contains('PublicKeyPath')) { $restArgs['PublicKeyPath'] = [string]$parsed.Values['PublicKeyPath'] }
                if ($parsed.Values.Contains('ExpectedKeyFingerprint')) { $restArgs['ExpectedKeyFingerprint'] = [string]$parsed.Values['ExpectedKeyFingerprint'] }
                if ($parsed.Switches['RequirePinnedKey']) { $restArgs['RequirePinnedKey'] = $true }
                if ($parsed.Switches['AllowMissingSidecar']) { $restArgs['AllowMissingSidecar'] = $true }
                if ($parsed.Switches['Force']) { $restArgs['Force'] = $true }
                if ($parsed.Switches['AllowDeleteExtraneous']) { $restArgs['AllowDeleteExtraneous'] = $true }
                if ($parsed.Switches['KeepPrevious']) { $restArgs['KeepPrevious'] = $true }
                if ($parsed.Switches['DryRun']) { $restArgs['DryRun'] = $true }
                $res = Restore-DfBackupArchive @restArgs
                Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                break
            }
            'keygen' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Force', 'Json') -ValueFlags @('OutDir', 'KeyId')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                if (-not $parsed.Values.Contains('OutDir')) { Fail 'DF_SIGNING_MISSING:OutDir' }
                $kgArgs = @{ OutDir = [string]$parsed.Values['OutDir'] }
                if ($parsed.Values.Contains('KeyId')) { $kgArgs['KeyId'] = [string]$parsed.Values['KeyId'] }
                if ($parsed.Switches['Force']) { $kgArgs['Force'] = $true }
                $res = New-DfSigningKeyPair @kgArgs
                Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                break
            }
            'sign' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Json') -ValueFlags @('ArtifactPath', 'PrivateKeyPath', 'OutPath', 'Signer')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                foreach ($req in @('ArtifactPath', 'PrivateKeyPath')) {
                    if (-not $parsed.Values.Contains($req)) { Fail "DF_SIGNING_MISSING:$req" }
                }
                $sgArgs = @{
                    ArtifactPath   = [string]$parsed.Values['ArtifactPath']
                    PrivateKeyPath = [string]$parsed.Values['PrivateKeyPath']
                }
                if ($parsed.Values.Contains('OutPath')) { $sgArgs['OutPath'] = [string]$parsed.Values['OutPath'] }
                if ($parsed.Values.Contains('Signer')) { $sgArgs['Signer'] = [string]$parsed.Values['Signer'] }
                $res = New-DfArtifactSignature @sgArgs
                Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                break
            }
            'verify-sig' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('RequirePinnedKey', 'Json') -ValueFlags @('ArtifactPath', 'SignaturePath', 'PublicKeyPath', 'ExpectedKeyFingerprint')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                if (-not $parsed.Values.Contains('ArtifactPath')) { Fail 'DF_SIGNING_MISSING:ArtifactPath' }
                $artPath = [string]$parsed.Values['ArtifactPath']
                $sigPath = if ($parsed.Values.Contains('SignaturePath')) { [string]$parsed.Values['SignaturePath'] } else { "$artPath.sig.json" }
                $vsArgs = @{
                    ArtifactPath  = $artPath
                    SignaturePath = $sigPath
                }
                if ($parsed.Values.Contains('PublicKeyPath')) { $vsArgs['ExpectedPublicKeyPath'] = [string]$parsed.Values['PublicKeyPath'] }
                if ($parsed.Values.Contains('ExpectedKeyFingerprint')) { $vsArgs['ExpectedKeyFingerprint'] = [string]$parsed.Values['ExpectedKeyFingerprint'] }
                if ($parsed.Switches['RequirePinnedKey']) { $vsArgs['RequirePinnedKey'] = $true }
                $res = Test-DfArtifactSignature @vsArgs
                Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                break
            }
            default { Fail "DF_UNKNOWN_BACKUP_SUBCOMMAND:$sub" }
        }
        break
    }

    'deps' {
        if ($rest.Count -lt 1) { Fail 'DF_DEPS_SUBCOMMAND_REQUIRED' }
        $sub = ([string]$rest[0]).Trim().ToLowerInvariant()
        $subRest = @(if ($rest.Count -gt 1) { $rest[1..($rest.Count - 1)] })
        Import-Module (Join-Path $PSScriptRoot 'lib/DepsAudit.psm1') -Force
        switch ($sub) {
            'audit' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Json') -ValueFlags @('ProjectRoot', 'Tier', 'SarifOutPath', 'ControlPlanePolicyPath')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                $auditArgs = @{ ProjectRoot = (Get-DepsProjectRoot $parsed.Values) }
                if ($parsed.Values.Contains('Tier')) { $auditArgs['Tier'] = [string]$parsed.Values['Tier'] }
                if ($parsed.Values.Contains('ControlPlanePolicyPath')) { $auditArgs['ControlPlanePolicyPath'] = [string]$parsed.Values['ControlPlanePolicyPath'] }
                $res = Invoke-DfDepsAudit @auditArgs
                if ($parsed.Values.Contains('SarifOutPath')) {
                    $sarifRes = ConvertTo-DfSarifReport -AuditResult $res -OutPath ([string]$parsed.Values['SarifOutPath'])
                    $res | Add-Member -MemberType NoteProperty -Name 'sarifOutPath' -Value $sarifRes.outPath -Force
                    $res | Add-Member -MemberType NoteProperty -Name 'sarifSha256' -Value $sarifRes.sarifSha256 -Force
                }
                Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                if ($res.status -ceq 'fail') { Fail 'DF_DEPS_AUDIT_FAILED' }
                break
            }
            'sbom' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Json') -ValueFlags @('ProjectRoot', 'OutPath', 'ControlPlanePolicyPath')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                $sbomArgs = @{ ProjectRoot = (Get-DepsProjectRoot $parsed.Values) }
                if ($parsed.Values.Contains('OutPath')) { $sbomArgs['OutPath'] = [string]$parsed.Values['OutPath'] }
                if ($parsed.Values.Contains('ControlPlanePolicyPath')) { $sbomArgs['ControlPlanePolicyPath'] = [string]$parsed.Values['ControlPlanePolicyPath'] }
                $res = New-DfSbom @sbomArgs
                Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                break
            }
            default { Fail "DF_UNKNOWN_DEPS_SUBCOMMAND:$sub" }
        }
        break
    }

    'profile' {
        if ($rest.Count -lt 1) { Fail 'DF_PROFILE_SUBCOMMAND_REQUIRED' }
        $sub = ([string]$rest[0]).Trim().ToLowerInvariant()
        $subRest = @(if ($rest.Count -gt 1) { $rest[1..($rest.Count - 1)] })
        Import-Module (Join-Path $PSScriptRoot 'lib/StudioProfile.psm1') -Force
        switch ($sub) {
            'list' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Json') -ValueFlags @('VaultPath')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                if (-not $parsed.Values.Contains('VaultPath')) { Fail 'DF_PROFILE_MISSING:VaultPath' }
                $res = Get-DfStudioProfiles -VaultPath ([string]$parsed.Values['VaultPath'])
                Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                break
            }
            'show' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Json') -ValueFlags @('VaultPath', 'Id')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                foreach ($req in @('VaultPath', 'Id')) {
                    if (-not $parsed.Values.Contains($req)) { Fail "DF_PROFILE_MISSING:$req" }
                }
                $all = Get-DfStudioProfiles -VaultPath ([string]$parsed.Values['VaultPath'])
                $hit = @($all.profiles | Where-Object { [string]$_['id'] -ceq [string]$parsed.Values['Id'] } | Select-Object -First 1)
                if ($hit.Count -eq 0) { Fail ("PROFILE_NOT_FOUND:" + [string]$parsed.Values['Id']) }
                Write-OutputResult -Data $hit[0] -AsJson ([bool]$parsed.Switches['Json'])
                break
            }
            'add' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Json') -ValueFlags @('VaultPath', 'Id', 'ClientName', 'Provider', 'GitAuthorName', 'GitAuthorEmail', 'SigningKeyRef', 'NdaLevel', 'DefaultTier')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                foreach ($req in @('VaultPath', 'Id', 'ClientName', 'Provider', 'GitAuthorName', 'GitAuthorEmail')) {
                    if (-not $parsed.Values.Contains($req)) { Fail "DF_PROFILE_MISSING:$req" }
                }
                $addArgs = @{
                    VaultPath      = [string]$parsed.Values['VaultPath']
                    Id             = [string]$parsed.Values['Id']
                    ClientName     = [string]$parsed.Values['ClientName']
                    Provider       = [string]$parsed.Values['Provider']
                    GitAuthorName  = [string]$parsed.Values['GitAuthorName']
                    GitAuthorEmail = [string]$parsed.Values['GitAuthorEmail']
                }
                if ($parsed.Values.Contains('SigningKeyRef')) { $addArgs['SigningKeyRef'] = [string]$parsed.Values['SigningKeyRef'] }
                if ($parsed.Values.Contains('NdaLevel')) { $addArgs['NdaLevel'] = [string]$parsed.Values['NdaLevel'] }
                if ($parsed.Values.Contains('DefaultTier')) { $addArgs['DefaultTier'] = [string]$parsed.Values['DefaultTier'] }
                $res = Add-DfStudioProfile @addArgs
                Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                break
            }
            'apply' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('DryRun', 'Json') -ValueFlags @('VaultPath', 'Id', 'RepoPath')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                foreach ($req in @('VaultPath', 'Id', 'RepoPath')) {
                    if (-not $parsed.Values.Contains($req)) { Fail "DF_PROFILE_MISSING:$req" }
                }
                $appArgs = @{
                    VaultPath = [string]$parsed.Values['VaultPath']
                    ProfileId = [string]$parsed.Values['Id']
                    RepoPath  = [string]$parsed.Values['RepoPath']
                }
                if ($parsed.Switches['DryRun']) { $appArgs['DryRun'] = $true }
                $res = Invoke-DfProfileApply @appArgs
                Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                break
            }
            'remove' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Json') -ValueFlags @('VaultPath', 'Id')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                foreach ($req in @('VaultPath', 'Id')) {
                    if (-not $parsed.Values.Contains($req)) { Fail "DF_PROFILE_MISSING:$req" }
                }
                $res = Remove-DfStudioProfile -VaultPath ([string]$parsed.Values['VaultPath']) -Id ([string]$parsed.Values['Id'])
                Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                break
            }
            default { Fail "DF_UNKNOWN_PROFILE_SUBCOMMAND:$sub" }
        }
        break
    }

    'template' {
        if ($rest.Count -lt 1) { Fail 'DF_TEMPLATE_SUBCOMMAND_REQUIRED' }
        $sub = $rest[0].ToLowerInvariant()
        $subRest = if ($rest.Count -gt 1) { @($rest[1..($rest.Count - 1)]) } else { @() }
        Import-Module (Join-Path $PSScriptRoot 'lib/TemplateFeedback.psm1') -Force
        switch ($sub) {
            'clone' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('InitGit', 'LinkTemplate', 'DryRun', 'Json') -ValueFlags @('ProjectRoot', 'Destination')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                if (-not $parsed.Values.Contains('Destination')) { Fail 'DF_TEMPLATE_MISSING:Destination' }
                $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                $cloneArgs = @{
                    SourceRoot  = $ctx.ProjectRoot
                    Destination = [string]$parsed.Values['Destination']
                }
                if ($parsed.Switches['InitGit']) { $cloneArgs['InitGit'] = $true }
                if ($parsed.Switches['LinkTemplate']) { $cloneArgs['LinkTemplate'] = $true }
                if ($parsed.Switches['DryRun']) { $cloneArgs['DryRun'] = $true }
                $res = Copy-DfTemplateClone @cloneArgs
                Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                break
            }
            'stamp' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('FromCurrent', 'DryRun', 'Json') -ValueFlags @('ProjectRoot', 'TemplateRoot')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                $stampArgs = @{ ProjectRoot = $ctx.ProjectRoot }
                if ($parsed.Values.Contains('TemplateRoot')) { $stampArgs['TemplateRoot'] = [string]$parsed.Values['TemplateRoot'] }
                if ($parsed.Switches['FromCurrent']) { $stampArgs['FromCurrent'] = $true }
                if ($parsed.Switches['DryRun']) { $stampArgs['DryRun'] = $true }
                $res = Set-DfTemplateOriginStamp @stampArgs
                Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                break
            }
            'diff' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Json') -ValueFlags @('ProjectRoot')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                $res = Get-DfTemplateDrift -ProjectRoot $ctx.ProjectRoot
                Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                break
            }
            'capture' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('IncludePatch', 'DryRun', 'Json') -ValueFlags @('ProjectRoot', 'Title', 'Category', 'Severity', 'Problem', 'Solution', 'Files', 'Verification', 'OriginAlias', 'TemplateRoot')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                foreach ($req in @('Title', 'Category', 'Problem', 'Solution')) {
                    if (-not $parsed.Values.Contains($req)) { Fail "DF_TEMPLATE_MISSING:$req" }
                }
                $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                $capArgs = @{
                    ProjectRoot = $ctx.ProjectRoot
                    Title       = [string]$parsed.Values['Title']
                    Category    = [string]$parsed.Values['Category']
                    Problem     = [string]$parsed.Values['Problem']
                    Solution    = [string]$parsed.Values['Solution']
                }
                if ($parsed.Values.Contains('Severity')) { $capArgs['Severity'] = [string]$parsed.Values['Severity'] }
                if ($parsed.Values.Contains('Files')) {
                    $capArgs['Files'] = @(([string]$parsed.Values['Files']) -split ',' | Where-Object { -not [string]::IsNullOrWhiteSpace($_) } | ForEach-Object { $_.Trim() })
                }
                if ($parsed.Values.Contains('Verification')) {
                    $capArgs['VerificationSteps'] = @(([string]$parsed.Values['Verification']) -split ';' | Where-Object { -not [string]::IsNullOrWhiteSpace($_) } | ForEach-Object { $_.Trim() })
                }
                if ($parsed.Values.Contains('OriginAlias')) { $capArgs['OriginAlias'] = [string]$parsed.Values['OriginAlias'] }
                if ($parsed.Values.Contains('TemplateRoot')) { $capArgs['TemplateRoot'] = [string]$parsed.Values['TemplateRoot'] }
                if ($parsed.Switches['IncludePatch']) { $capArgs['IncludePatch'] = $true }
                if ($parsed.Switches['DryRun']) { $capArgs['DryRun'] = $true }
                $res = New-DfTemplateImprovement @capArgs
                Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                break
            }
            'push' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('DryRun', 'Json') -ValueFlags @('ProjectRoot', 'TemplateRoot', 'Id')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                $pushArgs = @{ ProjectRoot = $ctx.ProjectRoot }
                if ($parsed.Values.Contains('TemplateRoot')) { $pushArgs['TemplateRoot'] = [string]$parsed.Values['TemplateRoot'] }
                if ($parsed.Values.Contains('Id')) { $pushArgs['Id'] = [string]$parsed.Values['Id'] }
                if ($parsed.Switches['DryRun']) { $pushArgs['DryRun'] = $true }
                $res = Publish-DfTemplateFeedback @pushArgs
                Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                break
            }
            'export' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('IncludePushed', 'DryRun', 'Json') -ValueFlags @('ProjectRoot', 'OutPath', 'SigningKeyPath', 'Signer')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                if (-not $parsed.Values.Contains('OutPath')) { Fail 'DF_TEMPLATE_MISSING:OutPath' }
                $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                $expArgs = @{
                    ProjectRoot = $ctx.ProjectRoot
                    OutPath     = [string]$parsed.Values['OutPath']
                }
                if ($parsed.Values.Contains('SigningKeyPath')) { $expArgs['SigningKeyPath'] = [string]$parsed.Values['SigningKeyPath'] }
                if ($parsed.Values.Contains('Signer')) { $expArgs['Signer'] = [string]$parsed.Values['Signer'] }
                if ($parsed.Switches['IncludePushed']) { $expArgs['IncludePushed'] = $true }
                if ($parsed.Switches['DryRun']) { $expArgs['DryRun'] = $true }
                $res = Export-DfTemplateFeedbackBundle @expArgs
                Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                break
            }
            'check-updates' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Json') -ValueFlags @('ProjectRoot', 'TemplateRoot')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                $chkArgs = @{ ProjectRoot = $ctx.ProjectRoot }
                if ($parsed.Values.Contains('TemplateRoot')) { $chkArgs['TemplateRoot'] = [string]$parsed.Values['TemplateRoot'] }
                $res = Get-DfTemplateUpdates @chkArgs
                Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                break
            }
            'upgrade' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('PruneRemoved', 'DryRun', 'Json') -ValueFlags @('ProjectRoot', 'TemplateRoot')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                $upgArgs = @{ ProjectRoot = $ctx.ProjectRoot }
                if ($parsed.Values.Contains('TemplateRoot')) { $upgArgs['TemplateRoot'] = [string]$parsed.Values['TemplateRoot'] }
                if ($parsed.Switches['PruneRemoved']) { $upgArgs['PruneRemoved'] = $true }
                if ($parsed.Switches['DryRun']) { $upgArgs['DryRun'] = $true }
                $res = Invoke-DfTemplateUpgrade @upgArgs
                Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                break
            }
            'rollback' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('DryRun', 'Force', 'Json') -ValueFlags @('ProjectRoot', 'BackupId')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                if (-not $parsed.Values.Contains('BackupId')) { Fail 'DF_TEMPLATE_MISSING:BackupId' }
                $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                $rbArgs = @{ ProjectRoot = $ctx.ProjectRoot; BackupId = [string]$parsed.Values['BackupId'] }
                if ($parsed.Switches['Force']) { $rbArgs['Force'] = $true }
                if ($parsed.Switches['DryRun']) { $rbArgs['DryRun'] = $true }
                $res = Restore-DfTemplateRollback @rbArgs
                Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                break
            }
            'inbox' {
                if ($subRest.Count -lt 1) { Fail 'DF_TEMPLATE_INBOX_ACTION_REQUIRED' }
                $act = $subRest[0].ToLowerInvariant()
                $actRest = if ($subRest.Count -gt 1) { @($subRest[1..($subRest.Count - 1)]) } else { @() }
                switch ($act) {
                    'list' {
                        $parsed = Parse-CliTokens -Tokens $actRest -SwitchFlags @('Json') -ValueFlags @('ProjectRoot', 'Bucket')
                        if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                        $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                        $inArgs = @{ TemplateRoot = $ctx.ProjectRoot; Action = 'list' }
                        if ($parsed.Values.Contains('Bucket')) { $inArgs['Bucket'] = [string]$parsed.Values['Bucket'] }
                        $res = Get-DfTemplateInbox @inArgs
                        Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                        break
                    }
                    'show' {
                        $parsed = Parse-CliTokens -Tokens $actRest -SwitchFlags @('Json') -ValueFlags @('ProjectRoot', 'Id')
                        if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                        if (-not $parsed.Values.Contains('Id')) { Fail 'DF_TEMPLATE_MISSING:Id' }
                        $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                        $res = Get-DfTemplateInbox -TemplateRoot $ctx.ProjectRoot -Action 'show' -Id ([string]$parsed.Values['Id'])
                        Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                        break
                    }
                    'validate' {
                        $parsed = Parse-CliTokens -Tokens $actRest -SwitchFlags @('Json') -ValueFlags @('ProjectRoot', 'Id')
                        if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                        if (-not $parsed.Values.Contains('Id')) { Fail 'DF_TEMPLATE_MISSING:Id' }
                        $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                        $res = Get-DfTemplateInbox -TemplateRoot $ctx.ProjectRoot -Action 'validate' -Id ([string]$parsed.Values['Id'])
                        Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                        break
                    }
                    'import' {
                        $parsed = Parse-CliTokens -Tokens $actRest -SwitchFlags @('RequirePinnedKey', 'DryRun', 'Json') -ValueFlags @('ProjectRoot', 'BundlePath', 'PublicKeyPath', 'ExpectedKeyFingerprint')
                        if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                        if (-not $parsed.Values.Contains('BundlePath')) { Fail 'DF_TEMPLATE_MISSING:BundlePath' }
                        $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                        $impArgs = @{ TemplateRoot = $ctx.ProjectRoot; BundlePath = [string]$parsed.Values['BundlePath'] }
                        if ($parsed.Values.Contains('PublicKeyPath')) { $impArgs['PublicKeyPath'] = [string]$parsed.Values['PublicKeyPath'] }
                        if ($parsed.Values.Contains('ExpectedKeyFingerprint')) { $impArgs['ExpectedKeyFingerprint'] = [string]$parsed.Values['ExpectedKeyFingerprint'] }
                        if ($parsed.Switches['RequirePinnedKey']) { $impArgs['RequirePinnedKey'] = $true }
                        if ($parsed.Switches['DryRun']) { $impArgs['DryRun'] = $true }
                        $res = Import-DfTemplateFeedbackBundle @impArgs
                        Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                        break
                    }
                    'accept' {
                        $parsed = Parse-CliTokens -Tokens $actRest -SwitchFlags @('DryRun', 'Json') -ValueFlags @('ProjectRoot', 'Id', 'TaskId')
                        if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                        if (-not $parsed.Values.Contains('Id')) { Fail 'DF_TEMPLATE_MISSING:Id' }
                        $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                        $accArgs = @{ TemplateRoot = $ctx.ProjectRoot; Id = [string]$parsed.Values['Id'] }
                        if ($parsed.Values.Contains('TaskId')) { $accArgs['TaskId'] = [string]$parsed.Values['TaskId'] }
                        if ($parsed.Switches['DryRun']) { $accArgs['DryRun'] = $true }
                        $res = Approve-DfTemplateInboxItem @accArgs
                        Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                        break
                    }
                    'reject' {
                        $parsed = Parse-CliTokens -Tokens $actRest -SwitchFlags @('DryRun', 'Json') -ValueFlags @('ProjectRoot', 'Id', 'Reason')
                        if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                        foreach ($req in @('Id', 'Reason')) {
                            if (-not $parsed.Values.Contains($req)) { Fail "DF_TEMPLATE_MISSING:$req" }
                        }
                        $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                        $rejArgs = @{ TemplateRoot = $ctx.ProjectRoot; Id = [string]$parsed.Values['Id']; Reason = [string]$parsed.Values['Reason'] }
                        if ($parsed.Switches['DryRun']) { $rejArgs['DryRun'] = $true }
                        $res = Deny-DfTemplateInboxItem @rejArgs
                        Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                        break
                    }
                    default { Fail "DF_UNKNOWN_TEMPLATE_INBOX_ACTION:$act" }
                }
                break
            }
            default { Fail "DF_UNKNOWN_TEMPLATE_SUBCOMMAND:$sub" }
        }
        break
    }

    'orch' {
        if ($rest.Count -lt 1) { Fail 'DF_ORCH_SUBCOMMAND_REQUIRED' }
        $sub = $rest[0].ToLowerInvariant()
        if ($sub -notin @('init', 'status', 'events', 'verify-chain', 'stats', 'reconcile', 'lease-info')) {
            Fail "DF_UNKNOWN_ORCH_SUBCOMMAND:$sub"
        }
        $subRest = if ($rest.Count -gt 1) { @($rest[1..($rest.Count - 1)]) } else { @() }
        $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('OnlyGreen', 'Json') -ValueFlags @('ProjectRoot', 'DbPath', 'Limit', 'TaskId', 'Provider', 'Model', 'Channel', 'BootId', 'ImportScoreboard')
        if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }

        $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
        Assert-NotBareAdminRoot $ctx
        $orchCliPath = Join-Path $PSScriptRoot '..\orchestrator\src\cli.mjs'
        if (-not (Test-Path -LiteralPath $orchCliPath -PathType Leaf)) {
            Fail 'DF_ORCH_CLI_MISSING'
        }

        $nodeArgs = [Collections.Generic.List[string]]::new()
        $nodeArgs.Add($sub)
        $nodeArgs.Add('--project-root')
        $nodeArgs.Add($ctx.ProjectRoot)
        if ($parsed.Values.Contains('DbPath')) { $nodeArgs.Add('--db'); $nodeArgs.Add([string]$parsed.Values['DbPath']) }
        if ($parsed.Values.Contains('Limit')) { $nodeArgs.Add('--limit'); $nodeArgs.Add([string]$parsed.Values['Limit']) }
        if ($parsed.Values.Contains('TaskId')) { $nodeArgs.Add('--task-id'); $nodeArgs.Add([string]$parsed.Values['TaskId']) }
        if ($parsed.Values.Contains('Provider')) { $nodeArgs.Add('--provider'); $nodeArgs.Add([string]$parsed.Values['Provider']) }
        if ($parsed.Values.Contains('Model')) { $nodeArgs.Add('--model'); $nodeArgs.Add([string]$parsed.Values['Model']) }
        if ($parsed.Values.Contains('Channel')) { $nodeArgs.Add('--channel'); $nodeArgs.Add([string]$parsed.Values['Channel']) }
        if ($parsed.Values.Contains('BootId')) { $nodeArgs.Add('--boot-id'); $nodeArgs.Add([string]$parsed.Values['BootId']) }
        if ($parsed.Values.Contains('ImportScoreboard')) { $nodeArgs.Add('--import-scoreboard'); $nodeArgs.Add([string]$parsed.Values['ImportScoreboard']) }
        if ($parsed.Switches['OnlyGreen']) { $nodeArgs.Add('--only-green') }
        $nodeArgs.Add('--json')

        $orchRes = Invoke-NodeJsonScript -ScriptPath $orchCliPath -ScriptArgs @($nodeArgs) -WorkingDirectory $ctx.ProjectRoot
        if ($orchRes.ExitCode -ne 0) {
            if (-not [string]::IsNullOrWhiteSpace($orchRes.StdOut)) { [Console]::Out.Write($orchRes.StdOut) }
            if (-not [string]::IsNullOrWhiteSpace($orchRes.StdErr)) { [Console]::Error.Write($orchRes.StdErr) }
            Fail "DF_ORCH_FAILED:$sub`:exit=$($orchRes.ExitCode)"
        }
        $orchObj = $orchRes.StdOut | ConvertFrom-Json
        Write-OutputResult -Data $orchObj -AsJson ([bool]$parsed.Switches['Json'])
        break
    }

    'ask' {
        Import-Module (Join-Path $PSScriptRoot 'lib/OperatorDesk.psm1') -Force
        $parsed = Parse-CliTokens -Tokens $rest -SwitchFlags @('Json') -ValueFlags @('DataRoot', 'ProjectRoot', 'ProjectId', 'ThreadId', 'Text', 'TextFile', 'Title', 'Intent', 'AuthorKind', 'AuthorId', 'Channel', 'ClientMessageId', 'ExpectedVersion')
        if ($parsed.Values.Contains('Text') -and $parsed.Values.Contains('TextFile')) {
            Fail 'DF_DESK_TEXT_CONFLICT'
        }
        $textVal = if ($parsed.Values.Contains('TextFile')) {
            $tfPath = [string]$parsed.Values['TextFile']
            if (-not [IO.File]::Exists($tfPath)) { Fail "DF_DESK_TEXT_FILE_NOT_FOUND:$tfPath" }
            [IO.File]::ReadAllText($tfPath, $utf8)
        } elseif ($parsed.Values.Contains('Text')) {
            [string]$parsed.Values['Text']
        } elseif ($parsed.Positionals.Count -gt 0) {
            $parsed.Positionals -join ' '
        } else {
            Fail 'DF_DESK_TEXT_REQUIRED'
        }
        $dataRootVal = if ($parsed.Values.Contains('DataRoot')) { [string]$parsed.Values['DataRoot'] } else { '' }
        $intentVal = if ($parsed.Values.Contains('Intent')) { [string]$parsed.Values['Intent'] } else { 'question' }
        $threadIdVal = if ($parsed.Values.Contains('ThreadId')) { [string]$parsed.Values['ThreadId'] } else { '' }
        if ([string]::IsNullOrWhiteSpace($threadIdVal)) {
            $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
            $titleVal = if ($parsed.Values.Contains('Title')) {
                [string]$parsed.Values['Title']
            } else {
                $tClean = $textVal.Trim()
                if ($tClean.Length -gt 80) { $tClean.Substring(0, 77) + '...' } else { $tClean }
            }
            $newThrArgs = @{
                DataRoot    = $dataRootVal
                ProjectRoot = $ctx.ProjectRoot
                Title       = $titleVal
                Intent      = $intentVal
            }
            if ($parsed.Values.Contains('ProjectId')) { $newThrArgs['ProjectId'] = [string]$parsed.Values['ProjectId'] }
            $createdThread = New-DfDeskThread @newThrArgs
            $threadIdVal = [string]$createdThread.thread_id
        }
        $askArgs = @{
            DataRoot = $dataRootVal
            ThreadId = $threadIdVal
            Text     = $textVal
            Intent   = $intentVal
        }
        if ($parsed.Values.Contains('AuthorKind')) { $askArgs['AuthorKind'] = [string]$parsed.Values['AuthorKind'] }
        if ($parsed.Values.Contains('AuthorId')) { $askArgs['AuthorId'] = [string]$parsed.Values['AuthorId'] }
        if ($parsed.Values.Contains('Channel')) { $askArgs['Channel'] = [string]$parsed.Values['Channel'] }
        if ($parsed.Values.Contains('ClientMessageId')) { $askArgs['ClientMessageId'] = [string]$parsed.Values['ClientMessageId'] }
        if ($parsed.Values.Contains('ExpectedVersion')) { $askArgs['ExpectedVersion'] = [int]$parsed.Values['ExpectedVersion'] }
        $res = Add-DfDeskMessage @askArgs
        Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
        break
    }

    'approve' {
        Import-Module (Join-Path $PSScriptRoot 'lib/OperatorDesk.psm1') -Force
        $parsed = Parse-CliTokens -Tokens $rest -SwitchFlags @('ConfirmStep2', 'Json') -ValueFlags @('DataRoot', 'ThreadId', 'GateType', 'Decision', 'OperationKey', 'TargetSha256', 'MsgId', 'PermitId', 'Rationale', 'OwnerDecisionsPath')
        if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
        foreach ($req in @('ThreadId', 'GateType', 'OperationKey', 'TargetSha256')) {
            if (-not $parsed.Values.Contains($req)) { Fail "DF_APPROVE_MISSING:$req" }
        }
        $appArgs = @{
            ThreadId     = [string]$parsed.Values['ThreadId']
            GateType     = [string]$parsed.Values['GateType']
            OperationKey = [string]$parsed.Values['OperationKey']
            TargetSha256 = [string]$parsed.Values['TargetSha256']
        }
        if ($parsed.Values.Contains('DataRoot')) { $appArgs['DataRoot'] = [string]$parsed.Values['DataRoot'] }
        if ($parsed.Values.Contains('Decision')) { $appArgs['Decision'] = [string]$parsed.Values['Decision'] }
        if ($parsed.Values.Contains('MsgId')) { $appArgs['MsgId'] = [string]$parsed.Values['MsgId'] }
        if ($parsed.Values.Contains('PermitId')) { $appArgs['PermitId'] = [string]$parsed.Values['PermitId'] }
        if ($parsed.Values.Contains('Rationale')) { $appArgs['Rationale'] = [string]$parsed.Values['Rationale'] }
        if ($parsed.Values.Contains('OwnerDecisionsPath')) { $appArgs['OwnerDecisionsPath'] = [string]$parsed.Values['OwnerDecisionsPath'] }
        if ($parsed.Switches['ConfirmStep2']) { $appArgs['ConfirmStep2'] = $true }
        $res = Invoke-DfDeskApprove @appArgs
        Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
        break
    }

    'desk' {
        if ($rest.Count -lt 1) { Fail 'DF_DESK_SUBCOMMAND_REQUIRED' }
        $sub = ([string]$rest[0]).Trim().ToLowerInvariant()
        $subRest = @(if ($rest.Count -gt 1) { $rest[1..($rest.Count - 1)] })
        Import-Module (Join-Path $PSScriptRoot 'lib/OperatorDesk.psm1') -Force

        switch ($sub) {
            'init' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Force', 'Json') -ValueFlags @('DataRoot')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                $initArgs = @{}
                if ($parsed.Values.Contains('DataRoot')) { $initArgs['DataRoot'] = [string]$parsed.Values['DataRoot'] }
                if ($parsed.Switches['Force']) { $initArgs['Force'] = $true }
                $res = Initialize-DfDeskDataRoot @initArgs
                Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                break
            }
            'roster' {
                $act = if ($subRest.Count -gt 0 -and -not ([string]$subRest[0]).StartsWith('-', [StringComparison]::Ordinal)) {
                    ([string]$subRest[0]).Trim().ToLowerInvariant()
                } else {
                    'list'
                }
                $actRest = if ($subRest.Count -gt 0 -and -not ([string]$subRest[0]).StartsWith('-', [StringComparison]::Ordinal)) {
                    if ($subRest.Count -gt 1) { @($subRest[1..($subRest.Count - 1)]) } else { @() }
                } else {
                    $subRest
                }
                switch ($act) {
                    'list' {
                        $parsed = Parse-CliTokens -Tokens $actRest -SwitchFlags @('Json') -ValueFlags @('DataRoot')
                        if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                        $rArgs = @{}
                        if ($parsed.Values.Contains('DataRoot')) { $rArgs['DataRoot'] = [string]$parsed.Values['DataRoot'] }
                        $res = Get-DfDeskRoster @rArgs
                        Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                        break
                    }
                    'enable' {
                        $parsed = Parse-CliTokens -Tokens $actRest -SwitchFlags @('Json') -ValueFlags @('DataRoot', 'AgentId')
                        if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                        if (-not $parsed.Values.Contains('AgentId')) { Fail 'DF_DESK_MISSING:AgentId' }
                        $sArgs = @{ AgentId = [string]$parsed.Values['AgentId']; EnabledGlobal = $true }
                        if ($parsed.Values.Contains('DataRoot')) { $sArgs['DataRoot'] = [string]$parsed.Values['DataRoot'] }
                        $res = Set-DfDeskRosterAgent @sArgs
                        Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                        break
                    }
                    'disable' {
                        $parsed = Parse-CliTokens -Tokens $actRest -SwitchFlags @('Json') -ValueFlags @('DataRoot', 'AgentId')
                        if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                        if (-not $parsed.Values.Contains('AgentId')) { Fail 'DF_DESK_MISSING:AgentId' }
                        $sArgs = @{ AgentId = [string]$parsed.Values['AgentId']; EnabledGlobal = $false }
                        if ($parsed.Values.Contains('DataRoot')) { $sArgs['DataRoot'] = [string]$parsed.Values['DataRoot'] }
                        $res = Set-DfDeskRosterAgent @sArgs
                        Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                        break
                    }
                    'lead' {
                        $parsed = Parse-CliTokens -Tokens $actRest -SwitchFlags @('Json') -ValueFlags @('DataRoot', 'AgentId')
                        if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                        if (-not $parsed.Values.Contains('AgentId')) { Fail 'DF_DESK_MISSING:AgentId' }
                        $lArgs = @{ AgentId = [string]$parsed.Values['AgentId'] }
                        if ($parsed.Values.Contains('DataRoot')) { $lArgs['DataRoot'] = [string]$parsed.Values['DataRoot'] }
                        $res = Set-DfDeskLeadAgent @lArgs
                        Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                        break
                    }
                    'set' {
                        $parsed = Parse-CliTokens -Tokens $actRest -SwitchFlags @('Json') -ValueFlags @('DataRoot', 'AgentId', 'Enabled', 'HealthStatus', 'AllowedDataClasses', 'VendorFamily', 'Transport', 'ExchangeDir', 'DisplayName')
                        if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                        if (-not $parsed.Values.Contains('AgentId')) { Fail 'DF_DESK_MISSING:AgentId' }
                        $sArgs = @{ AgentId = [string]$parsed.Values['AgentId'] }
                        if ($parsed.Values.Contains('DataRoot')) { $sArgs['DataRoot'] = [string]$parsed.Values['DataRoot'] }
                        if ($parsed.Values.Contains('Enabled')) {
                            $rawEnabled = ([string]$parsed.Values['Enabled']).Trim()
                            if ($rawEnabled -ieq 'true') {
                                $sArgs['EnabledGlobal'] = $true
                            } elseif ($rawEnabled -ieq 'false') {
                                $sArgs['EnabledGlobal'] = $false
                            } else {
                                Fail "DF_DESK_INVALID_BOOL:Enabled:$rawEnabled"
                            }
                        }
                        if ($parsed.Values.Contains('HealthStatus')) { $sArgs['HealthStatus'] = [string]$parsed.Values['HealthStatus'] }
                        if ($parsed.Values.Contains('AllowedDataClasses')) {
                            $sArgs['AllowedDataClasses'] = @(([string]$parsed.Values['AllowedDataClasses']).Split(',') | ForEach-Object { $_.Trim() } | Where-Object { $_ })
                        }
                        if ($parsed.Values.Contains('VendorFamily')) { $sArgs['VendorFamily'] = [string]$parsed.Values['VendorFamily'] }
                        if ($parsed.Values.Contains('Transport')) { $sArgs['Transport'] = [string]$parsed.Values['Transport'] }
                        if ($parsed.Values.Contains('ExchangeDir')) { $sArgs['ExchangeDir'] = [string]$parsed.Values['ExchangeDir'] }
                        if ($parsed.Values.Contains('DisplayName')) { $sArgs['DisplayName'] = [string]$parsed.Values['DisplayName'] }
                        $res = Set-DfDeskRosterAgent @sArgs
                        Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                        break
                    }
                    'add' {
                        $parsed = Parse-CliTokens -Tokens $actRest -SwitchFlags @('Disabled', 'Json') -ValueFlags @('DataRoot', 'AgentId', 'DisplayName', 'VendorFamily', 'Transport', 'Capabilities', 'AllowedDataClasses', 'DefaultRoleLens', 'CostTier', 'HealthStatus', 'ExchangeDir')
                        if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                        foreach ($req in @('AgentId', 'DisplayName', 'VendorFamily')) {
                            if (-not $parsed.Values.Contains($req)) { Fail "DF_DESK_MISSING:$req" }
                        }
                        $aArgs = @{
                            AgentId       = [string]$parsed.Values['AgentId']
                            DisplayName   = [string]$parsed.Values['DisplayName']
                            VendorFamily  = [string]$parsed.Values['VendorFamily']
                            EnabledGlobal = (-not [bool]$parsed.Switches['Disabled'])
                        }
                        if ($parsed.Values.Contains('DataRoot')) { $aArgs['DataRoot'] = [string]$parsed.Values['DataRoot'] }
                        if ($parsed.Values.Contains('Transport')) { $aArgs['Transport'] = [string]$parsed.Values['Transport'] }
                        if ($parsed.Values.Contains('Capabilities')) {
                            $aArgs['Capabilities'] = @(([string]$parsed.Values['Capabilities']).Split(',') | ForEach-Object { $_.Trim() } | Where-Object { $_ })
                        }
                        if ($parsed.Values.Contains('AllowedDataClasses')) {
                            $aArgs['AllowedDataClasses'] = @(([string]$parsed.Values['AllowedDataClasses']).Split(',') | ForEach-Object { $_.Trim() } | Where-Object { $_ })
                        }
                        if ($parsed.Values.Contains('DefaultRoleLens')) { $aArgs['DefaultRoleLens'] = [string]$parsed.Values['DefaultRoleLens'] }
                        if ($parsed.Values.Contains('CostTier')) { $aArgs['CostTier'] = [string]$parsed.Values['CostTier'] }
                        if ($parsed.Values.Contains('HealthStatus')) { $aArgs['HealthStatus'] = [string]$parsed.Values['HealthStatus'] }
                        if ($parsed.Values.Contains('ExchangeDir')) { $aArgs['ExchangeDir'] = [string]$parsed.Values['ExchangeDir'] }
                        $res = Add-DfDeskRosterAgent @aArgs
                        Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                        break
                    }
                    default { Fail "DF_UNKNOWN_DESK_ROSTER_ACTION:$act" }
                }
                break
            }
            'new' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Json') -ValueFlags @('DataRoot', 'ProjectRoot', 'ProjectId', 'Title', 'Intent', 'DispatchMode', 'TaskId', 'ThreadId', 'TtlDays')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                if (-not $parsed.Values.Contains('Title')) { Fail 'DF_DESK_MISSING:Title' }
                $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                $nArgs = @{
                    ProjectRoot = $ctx.ProjectRoot
                    Title       = [string]$parsed.Values['Title']
                }
                if ($parsed.Values.Contains('DataRoot')) { $nArgs['DataRoot'] = [string]$parsed.Values['DataRoot'] }
                if ($parsed.Values.Contains('ProjectId')) { $nArgs['ProjectId'] = [string]$parsed.Values['ProjectId'] }
                if ($parsed.Values.Contains('Intent')) { $nArgs['Intent'] = [string]$parsed.Values['Intent'] }
                if ($parsed.Values.Contains('DispatchMode')) { $nArgs['DispatchMode'] = [string]$parsed.Values['DispatchMode'] }
                if ($parsed.Values.Contains('TaskId')) { $nArgs['TaskId'] = [string]$parsed.Values['TaskId'] }
                if ($parsed.Values.Contains('ThreadId')) { $nArgs['ThreadId'] = [string]$parsed.Values['ThreadId'] }
                if ($parsed.Values.Contains('TtlDays')) { $nArgs['TtlDays'] = [int]$parsed.Values['TtlDays'] }
                $res = New-DfDeskThread @nArgs
                Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                break
            }
            'list' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Json') -ValueFlags @('DataRoot', 'ProjectId', 'State')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                $lArgs = @{}
                if ($parsed.Values.Contains('DataRoot')) { $lArgs['DataRoot'] = [string]$parsed.Values['DataRoot'] }
                if ($parsed.Values.Contains('ProjectId')) { $lArgs['ProjectId'] = [string]$parsed.Values['ProjectId'] }
                if ($parsed.Values.Contains('State')) { $lArgs['State'] = [string]$parsed.Values['State'] }
                $res = Get-DfDeskThreadList @lArgs
                Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                break
            }
            'read' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Json') -ValueFlags @('DataRoot', 'ThreadId')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                if (-not $parsed.Values.Contains('ThreadId')) { Fail 'DF_DESK_MISSING:ThreadId' }
                $rdArgs = @{ ThreadId = [string]$parsed.Values['ThreadId'] }
                if ($parsed.Values.Contains('DataRoot')) { $rdArgs['DataRoot'] = [string]$parsed.Values['DataRoot'] }
                $res = Get-DfDeskThread @rdArgs
                Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                break
            }
            'ask' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Json') -ValueFlags @('DataRoot', 'ProjectRoot', 'ProjectId', 'ThreadId', 'Text', 'TextFile', 'Title', 'Intent', 'AuthorKind', 'AuthorId', 'Channel', 'ClientMessageId', 'ExpectedVersion')
                if ($parsed.Values.Contains('Text') -and $parsed.Values.Contains('TextFile')) {
                    Fail 'DF_DESK_TEXT_CONFLICT'
                }
                $textVal = if ($parsed.Values.Contains('TextFile')) {
                    $tfPath = [string]$parsed.Values['TextFile']
                    if (-not [IO.File]::Exists($tfPath)) { Fail "DF_DESK_TEXT_FILE_NOT_FOUND:$tfPath" }
                    [IO.File]::ReadAllText($tfPath, $utf8)
                } elseif ($parsed.Values.Contains('Text')) {
                    [string]$parsed.Values['Text']
                } elseif ($parsed.Positionals.Count -gt 0) {
                    $parsed.Positionals -join ' '
                } else {
                    Fail 'DF_DESK_TEXT_REQUIRED'
                }
                $dataRootVal = if ($parsed.Values.Contains('DataRoot')) { [string]$parsed.Values['DataRoot'] } else { '' }
                $intentVal = if ($parsed.Values.Contains('Intent')) { [string]$parsed.Values['Intent'] } else { 'question' }
                $threadIdVal = if ($parsed.Values.Contains('ThreadId')) { [string]$parsed.Values['ThreadId'] } else { '' }
                if ([string]::IsNullOrWhiteSpace($threadIdVal)) {
                    $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                    $titleVal = if ($parsed.Values.Contains('Title')) {
                        [string]$parsed.Values['Title']
                    } else {
                        $tClean = $textVal.Trim()
                        if ($tClean.Length -gt 80) { $tClean.Substring(0, 77) + '...' } else { $tClean }
                    }
                    $newThrArgs = @{
                        DataRoot    = $dataRootVal
                        ProjectRoot = $ctx.ProjectRoot
                        Title       = $titleVal
                        Intent      = $intentVal
                    }
                    if ($parsed.Values.Contains('ProjectId')) { $newThrArgs['ProjectId'] = [string]$parsed.Values['ProjectId'] }
                    $createdThread = New-DfDeskThread @newThrArgs
                    $threadIdVal = [string]$createdThread.thread_id
                }
                $askArgs = @{
                    DataRoot = $dataRootVal
                    ThreadId = $threadIdVal
                    Text     = $textVal
                    Intent   = $intentVal
                }
                if ($parsed.Values.Contains('AuthorKind')) { $askArgs['AuthorKind'] = [string]$parsed.Values['AuthorKind'] }
                if ($parsed.Values.Contains('AuthorId')) { $askArgs['AuthorId'] = [string]$parsed.Values['AuthorId'] }
                if ($parsed.Values.Contains('Channel')) { $askArgs['Channel'] = [string]$parsed.Values['Channel'] }
                if ($parsed.Values.Contains('ClientMessageId')) { $askArgs['ClientMessageId'] = [string]$parsed.Values['ClientMessageId'] }
                if ($parsed.Values.Contains('ExpectedVersion')) { $askArgs['ExpectedVersion'] = [int]$parsed.Values['ExpectedVersion'] }
                $res = Add-DfDeskMessage @askArgs
                Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                break
            }
            'dispatch' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('AllEnabled', 'IncludeManualRelay', 'AllowRedactedManualRelay', 'DryRun', 'Json') -ValueFlags @('DataRoot', 'ProjectRoot', 'ThreadId', 'Prompt', 'PromptFile', 'Agents', 'Preset', 'DispatchMode', 'LeadAgentId', 'QuorumMin', 'ExchangeRoot', 'SharedKbRoot')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                if (-not $parsed.Values.Contains('ThreadId')) { Fail 'DF_DESK_MISSING:ThreadId' }
                if ($parsed.Values.Contains('Prompt') -and $parsed.Values.Contains('PromptFile')) {
                    Fail 'DF_DESK_PROMPT_CONFLICT'
                }
                $promptVal = if ($parsed.Values.Contains('PromptFile')) {
                    $pfPath = [string]$parsed.Values['PromptFile']
                    if (-not [IO.File]::Exists($pfPath)) { Fail "DF_DESK_PROMPT_FILE_NOT_FOUND:$pfPath" }
                    [IO.File]::ReadAllText($pfPath, $utf8)
                } elseif ($parsed.Values.Contains('Prompt')) {
                    [string]$parsed.Values['Prompt']
                } else {
                    Fail 'DF_DESK_MISSING:Prompt'
                }
                $dArgs = @{
                    ThreadId = [string]$parsed.Values['ThreadId']
                    Prompt   = $promptVal
                }
                if ($parsed.Values.Contains('DataRoot')) { $dArgs['DataRoot'] = [string]$parsed.Values['DataRoot'] }
                if ($parsed.Values.Contains('ProjectRoot')) { $dArgs['ProjectRoot'] = [string]$parsed.Values['ProjectRoot'] }
                if ($parsed.Values.Contains('Agents')) {
                    $dArgs['AgentIds'] = @(([string]$parsed.Values['Agents']).Split(',') | ForEach-Object { $_.Trim() } | Where-Object { $_ })
                }
                if ($parsed.Values.Contains('Preset')) { $dArgs['PresetId'] = [string]$parsed.Values['Preset'] }
                if ($parsed.Switches['AllEnabled']) { $dArgs['AllEnabled'] = $true }
                if ($parsed.Values.Contains('DispatchMode')) { $dArgs['DispatchMode'] = [string]$parsed.Values['DispatchMode'] }
                if ($parsed.Values.Contains('LeadAgentId')) { $dArgs['LeadAgentId'] = [string]$parsed.Values['LeadAgentId'] }
                if ($parsed.Values.Contains('QuorumMin')) { $dArgs['QuorumMin'] = [int]$parsed.Values['QuorumMin'] }
                if ($parsed.Values.Contains('ExchangeRoot')) { $dArgs['ExchangeRoot'] = [string]$parsed.Values['ExchangeRoot'] }
                if ($parsed.Values.Contains('SharedKbRoot')) { $dArgs['SharedKbRoot'] = [string]$parsed.Values['SharedKbRoot'] }
                if ($parsed.Switches['IncludeManualRelay']) { $dArgs['IncludeManualRelay'] = $true }
                if ($parsed.Switches['AllowRedactedManualRelay']) { $dArgs['AllowRedactedManualRelay'] = $true }
                if ($parsed.Switches['DryRun']) { $dArgs['DryRun'] = $true }
                $res = Invoke-DfDeskDispatch @dArgs
                Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                break
            }
            'collect' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Json') -ValueFlags @('DataRoot', 'ThreadId', 'AgentId', 'DispatchId', 'ExchangeRoot', 'ResponseText', 'ResponsePath', 'ExpectedSha256')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                foreach ($req in @('ThreadId', 'AgentId')) {
                    if (-not $parsed.Values.Contains($req)) { Fail "DF_DESK_MISSING:$req" }
                }
                $cArgs = @{
                    ThreadId = [string]$parsed.Values['ThreadId']
                    AgentId  = [string]$parsed.Values['AgentId']
                }
                if ($parsed.Values.Contains('DataRoot')) { $cArgs['DataRoot'] = [string]$parsed.Values['DataRoot'] }
                if ($parsed.Values.Contains('DispatchId')) { $cArgs['DispatchId'] = [string]$parsed.Values['DispatchId'] }
                if ($parsed.Values.Contains('ExchangeRoot')) { $cArgs['ExchangeRoot'] = [string]$parsed.Values['ExchangeRoot'] }
                if ($parsed.Values.Contains('ResponseText')) { $cArgs['ResponseText'] = [string]$parsed.Values['ResponseText'] }
                if ($parsed.Values.Contains('ResponsePath')) { $cArgs['ResponsePath'] = [string]$parsed.Values['ResponsePath'] }
                if ($parsed.Values.Contains('ExpectedSha256')) { $cArgs['ExpectedSha256'] = [string]$parsed.Values['ExpectedSha256'] }
                $res = Invoke-DfDeskCollectResponse @cArgs
                Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                break
            }
            'synthesize' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('ForceQuorum', 'Json') -ValueFlags @('DataRoot', 'ThreadId', 'DispatchId', 'QuorumMin')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                if (-not $parsed.Values.Contains('ThreadId')) { Fail 'DF_DESK_MISSING:ThreadId' }
                $sArgs = @{ ThreadId = [string]$parsed.Values['ThreadId'] }
                if ($parsed.Values.Contains('DataRoot')) { $sArgs['DataRoot'] = [string]$parsed.Values['DataRoot'] }
                if ($parsed.Values.Contains('DispatchId')) { $sArgs['DispatchId'] = [string]$parsed.Values['DispatchId'] }
                if ($parsed.Values.Contains('QuorumMin')) { $sArgs['QuorumMin'] = [int]$parsed.Values['QuorumMin'] }
                if ($parsed.Switches['ForceQuorum']) { $sArgs['ForceQuorum'] = $true }
                $res = Invoke-DfDeskSynthesize @sArgs
                Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                break
            }
            'approve' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('ConfirmStep2', 'Json') -ValueFlags @('DataRoot', 'ThreadId', 'GateType', 'Decision', 'OperationKey', 'TargetSha256', 'MsgId', 'PermitId', 'Rationale', 'OwnerDecisionsPath')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                foreach ($req in @('ThreadId', 'GateType', 'OperationKey', 'TargetSha256')) {
                    if (-not $parsed.Values.Contains($req)) { Fail "DF_APPROVE_MISSING:$req" }
                }
                $appArgs = @{
                    ThreadId     = [string]$parsed.Values['ThreadId']
                    GateType     = [string]$parsed.Values['GateType']
                    OperationKey = [string]$parsed.Values['OperationKey']
                    TargetSha256 = [string]$parsed.Values['TargetSha256']
                }
                if ($parsed.Values.Contains('DataRoot')) { $appArgs['DataRoot'] = [string]$parsed.Values['DataRoot'] }
                if ($parsed.Values.Contains('Decision')) { $appArgs['Decision'] = [string]$parsed.Values['Decision'] }
                if ($parsed.Values.Contains('MsgId')) { $appArgs['MsgId'] = [string]$parsed.Values['MsgId'] }
                if ($parsed.Values.Contains('PermitId')) { $appArgs['PermitId'] = [string]$parsed.Values['PermitId'] }
                if ($parsed.Values.Contains('Rationale')) { $appArgs['Rationale'] = [string]$parsed.Values['Rationale'] }
                if ($parsed.Values.Contains('OwnerDecisionsPath')) { $appArgs['OwnerDecisionsPath'] = [string]$parsed.Values['OwnerDecisionsPath'] }
                if ($parsed.Switches['ConfirmStep2']) { $appArgs['ConfirmStep2'] = $true }
                $res = Invoke-DfDeskApprove @appArgs
                Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                break
            }
            'export' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('DryRun', 'Json') -ValueFlags @('DataRoot', 'ProjectRoot', 'ThreadId', 'TaskId', 'OutPath')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                if (-not $parsed.Values.Contains('ThreadId')) { Fail 'DF_DESK_MISSING:ThreadId' }
                $eArgs = @{ ThreadId = [string]$parsed.Values['ThreadId'] }
                if ($parsed.Values.Contains('DataRoot')) { $eArgs['DataRoot'] = [string]$parsed.Values['DataRoot'] }
                if ($parsed.Values.Contains('ProjectRoot')) { $eArgs['ProjectRoot'] = [string]$parsed.Values['ProjectRoot'] }
                if ($parsed.Values.Contains('TaskId')) { $eArgs['TaskId'] = [string]$parsed.Values['TaskId'] }
                if ($parsed.Values.Contains('OutPath')) { $eArgs['OutPath'] = [string]$parsed.Values['OutPath'] }
                if ($parsed.Switches['DryRun']) { $eArgs['DryRun'] = $true }
                $res = Export-DfDeskThreadToGit @eArgs
                Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                break
            }
            'purge' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Archive', 'DryRun', 'Json') -ValueFlags @('DataRoot', 'Mode', 'TtlDays', 'AsOfUtc', 'ThreadId', 'IndexDbPath')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                $pArgs = @{}
                if ($parsed.Values.Contains('DataRoot')) { $pArgs['DataRoot'] = [string]$parsed.Values['DataRoot'] }
                if ($parsed.Values.Contains('Mode')) { $pArgs['Mode'] = [string]$parsed.Values['Mode'] }
                if ($parsed.Values.Contains('TtlDays')) { $pArgs['TtlDays'] = [int]$parsed.Values['TtlDays'] }
                if ($parsed.Values.Contains('AsOfUtc')) { $pArgs['AsOfUtc'] = [string]$parsed.Values['AsOfUtc'] }
                if ($parsed.Values.Contains('ThreadId')) { $pArgs['ThreadId'] = [string]$parsed.Values['ThreadId'] }
                if ($parsed.Values.Contains('IndexDbPath')) { $pArgs['IndexDbPath'] = [string]$parsed.Values['IndexDbPath'] }
                if ($parsed.Switches['Archive']) { $pArgs['Archive'] = $true }
                if ($parsed.Switches['DryRun']) { $pArgs['DryRun'] = $true }
                $res = Invoke-DfDeskPurge @pArgs
                Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                break
            }
            'status' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Json') -ValueFlags @('DataRoot', 'ProjectRoot', 'ExchangeRoot', 'HubRoot', 'OwnerDecisionsPath')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                $stArgs = @{}
                if ($parsed.Values.Contains('DataRoot')) { $stArgs['DataRoot'] = [string]$parsed.Values['DataRoot'] }
                if ($parsed.Values.Contains('ProjectRoot')) { $stArgs['ProjectRoot'] = [string]$parsed.Values['ProjectRoot'] }
                if ($parsed.Values.Contains('ExchangeRoot')) { $stArgs['ExchangeRoot'] = [string]$parsed.Values['ExchangeRoot'] }
                if ($parsed.Values.Contains('HubRoot')) { $stArgs['HubRoot'] = [string]$parsed.Values['HubRoot'] }
                if ($parsed.Values.Contains('OwnerDecisionsPath')) { $stArgs['OwnerDecisionsPath'] = [string]$parsed.Values['OwnerDecisionsPath'] }
                $res = Get-DfDeskStatus @stArgs
                Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                break
            }
            default { Fail "DF_UNKNOWN_DESK_SUBCOMMAND:$sub" }
        }
        break
    }

    'design' {
        if ($rest.Count -lt 1) { Fail 'DF_DESIGN_SUBCOMMAND_REQUIRED' }
        $sub = $rest[0].ToLowerInvariant()
        $subRest = if ($rest.Count -gt 1) { @($rest[1..($rest.Count - 1)]) } else { @() }
        Import-Module (Join-Path $PSScriptRoot 'lib/DesignEngine.psm1') -Force
        $cpRoot = Split-Path -Parent $PSScriptRoot

        switch ($sub) {
            'tokens' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Json') -ValueFlags @('Mode', 'TokensPath', 'Target', 'OutDir', 'ProjectRoot')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                $tokArgs = @{ ControlPlaneRoot = $cpRoot }
                if ($parsed.Values.Contains('Mode')) { $tokArgs['Mode'] = [string]$parsed.Values['Mode'] }
                if ($parsed.Values.Contains('TokensPath')) { $tokArgs['TokensPath'] = [string]$parsed.Values['TokensPath'] }
                if ($parsed.Values.Contains('Target')) { $tokArgs['Target'] = [string]$parsed.Values['Target'] }
                if ($parsed.Values.Contains('OutDir')) { $tokArgs['OutDir'] = [string]$parsed.Values['OutDir'] }
                $res = Invoke-DfDesignTokens @tokArgs
                Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                if ($res.status -ceq 'fail') { Fail 'DF_DESIGN_TOKENS_FAILED' }
                break
            }
            'synthesize' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Json') -ValueFlags @('ProjectId', 'Domain', 'IdentityMode', 'ProjectRoot')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                $synArgs = @{ ControlPlaneRoot = $cpRoot }
                if ($parsed.Values.Contains('ProjectId')) { $synArgs['ProjectId'] = [string]$parsed.Values['ProjectId'] }
                if ($parsed.Values.Contains('Domain')) { $synArgs['Domain'] = [string]$parsed.Values['Domain'] }
                if ($parsed.Values.Contains('IdentityMode')) { $synArgs['IdentityMode'] = [string]$parsed.Values['IdentityMode'] }
                $res = Invoke-DfDesignSynthesize @synArgs
                Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                break
            }
            'themes' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Json') -ValueFlags @('ProjectRoot')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                $res = Get-DfDesignThemes -ControlPlaneRoot $cpRoot
                Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                break
            }
            'catalog' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Json') -ValueFlags @('Query', 'ProjectRoot')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                if (-not $parsed.Values.Contains('Query')) { Fail 'DF_DESIGN_MISSING:Query' }
                $res = Search-DfDesignCatalog -ControlPlaneRoot $cpRoot -Query ([string]$parsed.Values['Query'])
                Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                break
            }
            'audit' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Strict', 'Json') -ValueFlags @('ProjectRoot', 'SarifOutPath')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                $audArgs = @{ ControlPlaneRoot = $cpRoot; ProjectRoot = $ctx.ProjectRoot }
                if ($parsed.Switches['Strict']) { $audArgs['Strict'] = $true }
                if ($parsed.Values.Contains('SarifOutPath')) { $audArgs['SarifOutPath'] = [string]$parsed.Values['SarifOutPath'] }
                $res = Invoke-DfDesignAudit @audArgs
                Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                if ($res.status -ceq 'fail') { Fail 'DF_DESIGN_AUDIT_FAILED' }
                break
            }
            default { Fail "DF_UNKNOWN_DESIGN_SUBCOMMAND:$sub" }
        }
        break
    }

    default { Fail "DF_UNKNOWN_COMMAND:$commandKey" }
}
