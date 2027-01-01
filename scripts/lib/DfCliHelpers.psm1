#Requires -Version 7.6
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$script:utf8 = [Text.UTF8Encoding]::new($false, $true)
$script:DfScriptsRoot = Split-Path -Parent $PSScriptRoot
$utf8 = $script:utf8
function Fail([string]$Code) {
    throw $Code
}

function Get-DfTaskCardStatus {
    param([Parameter(Mandatory)][string]$RawText)
    # Ignore code fences so Markdown examples inside cards cannot shadow the real status field.
    $fence = ''
    $afterHeading = $false
    $frontmatterStatus = ''
    $bodyText = $RawText.TrimStart([char]0xFEFF)
    if ($bodyText -match '(?s)\A---[ \t]*\r?\n(.*?)\r?\n---[ \t]*(?:\r?\n|\z)(.*)\z') {
        $fmMatch = [regex]::Match($Matches[1], '(?m)^status[ \t]*:[ \t]*["'']?([a-z0-9_-]+)["'']?')
        if ($fmMatch.Success) { $frontmatterStatus = $fmMatch.Groups[1].Value.ToLowerInvariant() }
        $bodyText = $Matches[2]
    }
    $reader = [IO.StringReader]::new($bodyText)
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

            if ($line -match '^(?:[-*][ \t]+)?\*{0,2}Статус\*{0,2}[ \t]*:\*{0,2}[ \t]*(?:\*\*|`)?([a-z0-9_-]+)') {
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
    if ($frontmatterStatus) { return $frontmatterStatus }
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
                $next = [string]$tokenList[$i + 1]
                if ($next.StartsWith('-', [StringComparison]::Ordinal)) {
                    $nextNorm = $next.TrimStart('-')
                    $isKnownOpt = ($next -ceq '--') -or
                        ($null -ne ($SwitchFlags | Where-Object { $_ -ieq $nextNorm } | Select-Object -First 1)) -or
                        ($null -ne ($ValueFlags | Where-Object { $_ -ieq $nextNorm } | Select-Object -First 1))
                    $isNum = $next -match '^-(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$'
                    if ($isKnownOpt -or ($matchedValue -ine 'BaseRef' -and -not $isNum)) {
                        Fail "DF_MISSING_OPTION_VALUE:$matchedValue"
                    }
                }
                $values[$matchedValue] = $tokenList[$i + 1]
                $i++
                continue
            }
            Fail "DF_UNKNOWN_OPTION:$tok (use 'df help')"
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
        return (Resolve-Path -LiteralPath (Join-Path $script:DfScriptsRoot '..')).Path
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
        (Resolve-Path -LiteralPath (Join-Path $script:DfScriptsRoot '..')).Path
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
        ScriptsRoot     = (Join-Path $script:DfScriptsRoot '')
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
        [switch]$AsJson,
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

    $defaultPath = Join-Path $script:DfScriptsRoot '../config/worktree-quarantine.json'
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
    param($Report, [switch]$AsJson)

    $jsonDepth = 12
    if ($Report.status -ceq 'timeout') {
        $jsonDepth = 100
        $WarningPreference = 'SilentlyContinue'
    }
    Write-OutputResult -Data $Report -AsJson:$AsJson -JsonDepth $jsonDepth -HumanFormatter {
        param($data)
        Write-Output ("df doctor ({0}) — {1}" -f $data.mode, $data.status.ToUpperInvariant())
        foreach ($key in $data.checks.Keys) {
            $check = $data.checks[$key]
            $mark = if ($key -ceq 'templateFeedback' -and $check['mode'] -ceq 'error') { 'ERROR' }
                elseif (-not $check.pass) { 'FAIL' }
                elseif ($key -ceq 'longPaths' -and $check['status'] -ceq 'warn') { 'WARN' }
                elseif ($key -ceq 'pluginSync' -and $check['status'] -ceq 'drifted') { 'WARN' }
                elseif ($key -ceq 'autoCalibrate' -and $check['status'] -ceq 'pending') { 'WARN' }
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

Export-ModuleMember -Function @(
    'Fail',
    'Get-DfTaskCardStatus',
    'Get-DfTaskListItem',
    'Get-DfLongPathDiagnostics',
    'Invoke-CleanGit',
    'Invoke-PwshScript',
    'Invoke-NodeJsonScript',
    'Parse-CliTokens',
    'Get-DepsProjectRoot',
    'Resolve-ProjectContext',
    'Assert-NotBareAdminRoot',
    'Read-JsonIfExists',
    'Write-Utf8Stdout',
    'Write-OutputResult',
    'Assert-SafeGitRef',
    'Read-DfQuarantineConfig',
    'Get-DfQuarantinedBranches',
    'Write-DoctorReport',
    'Get-GitBaseSyncStatus'
)
