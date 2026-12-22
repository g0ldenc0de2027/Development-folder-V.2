#Requires -Version 7.6
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$script:ProfileKbIndex = Import-Module (Join-Path $PSScriptRoot 'KbIndex.psm1') -Global -Force -PassThru

$script:ProfileUtf8 = [Text.UTF8Encoding]::new($false, $true)
$script:ValidProviders = @('github', 'gitlab', 'bitbucket', 'custom')
$script:ValidNdaLevels = @('public', 'private-cloud-ai-ok', 'strict-local-only')
$script:ValidTiers = @('C1', 'C2', 'C3')

function Invoke-ProfileGit {
    param(
        [Parameter(Mandatory)][string]$WorkingDirectory,
        [Parameter(Mandatory)][string[]]$Arguments
    )

    $gitExe = Get-Command git -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($null -eq $gitExe) { throw 'PROFILE_GIT_UNAVAILABLE' }

    $psi = [Diagnostics.ProcessStartInfo]::new($gitExe.Source)
    $psi.UseShellExecute = $false
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.StandardOutputEncoding = $script:ProfileUtf8
    $psi.StandardErrorEncoding = $script:ProfileUtf8
    foreach ($k in @($psi.Environment.Keys)) {
        if ($k.StartsWith('GIT_', [StringComparison]::OrdinalIgnoreCase)) { $null = $psi.Environment.Remove($k) }
    }
    $psi.Environment['GCM_INTERACTIVE'] = 'never'
    $psi.Environment['LC_ALL'] = 'C'
    $psi.Environment['GIT_CONFIG_NOSYSTEM'] = '1'

    foreach ($a in (@('--no-pager', '--no-optional-locks', '-C', $WorkingDirectory) + $Arguments)) {
        $psi.ArgumentList.Add($a)
    }

    $p = [Diagnostics.Process]::Start($psi)
    try {
        $outTask = $p.StandardOutput.ReadToEndAsync()
        $errTask = $p.StandardError.ReadToEndAsync()
        if (-not $p.WaitForExit(30000)) {
            try { if (-not $p.HasExited) { $p.Kill($true) } } catch {}
            try { $null = [Threading.Tasks.Task]::WaitAll(@($outTask, $errTask), 2000) } catch {}
            throw 'PROFILE_GIT_TIMEOUT'
        }
        $out = $outTask.GetAwaiter().GetResult()
        $err = $errTask.GetAwaiter().GetResult()
        return [pscustomobject]@{
            ExitCode = $p.ExitCode
            StdOut   = $out.Trim()
            StdErr   = $err.Trim()
        }
    } finally {
        $p.Dispose()
    }
}

function Read-ProfileVault {
    param([Parameter(Mandatory)][string]$VaultPath)

    $safePath = Assert-KbLocalPath -Path $VaultPath -MustExist $false
    if (-not [IO.File]::Exists($safePath)) {
        return [ordered]@{
            schemaVersion = 1
            profiles      = [Collections.Generic.List[object]]::new()
        }
    }
    try {
        $raw = [IO.File]::ReadAllText($safePath, $script:ProfileUtf8) | ConvertFrom-Json -AsHashtable
    } catch {
        throw 'PROFILE_VAULT_INVALID'
    }
    if ($raw -isnot [Collections.IDictionary] -or -not $raw.ContainsKey('schemaVersion') -or ($null -eq $raw['schemaVersion'])) {
        throw 'PROFILE_VAULT_INVALID'
    }
    [int]$sv = 0
    if (-not [int]::TryParse([string]$raw['schemaVersion'], [ref]$sv) -or $sv -ne 1) {
        throw 'PROFILE_VAULT_INVALID'
    }
    if (-not $raw.ContainsKey('profiles') -or $null -eq $raw['profiles']) {
        throw 'PROFILE_VAULT_INVALID'
    }
    if ($raw['profiles'] -is [string] -or $raw['profiles'] -is [Collections.IDictionary]) {
        throw 'PROFILE_VAULT_INVALID'
    }
    $list = [Collections.Generic.List[object]]::new()
    foreach ($p in @($raw['profiles'])) {
        if ($null -eq $p) { continue }
        if ($p -isnot [Collections.IDictionary]) { throw 'PROFILE_VAULT_INVALID' }
        $list.Add($p)
    }
    return [ordered]@{
        schemaVersion = 1
        profiles      = $list
    }
}

function Write-ProfileVaultAtomic {
    param(
        [Parameter(Mandatory)][string]$VaultPath,
        [Parameter(Mandatory)]$VaultData
    )

    $safePath = Assert-KbLocalPath -Path $VaultPath -MustExist $false
    $dir = Split-Path -Parent $safePath
    if (-not [IO.Directory]::Exists($dir)) {
        [void][IO.Directory]::CreateDirectory($dir)
    }

    $outObj = [ordered]@{
        schemaVersion = 1
        profiles      = @($VaultData['profiles'])
    }
    $json = (($outObj | ConvertTo-Json -Depth 8) -replace "`r`n", "`n").TrimEnd() + "`n"
    $tmpPath = "$safePath.tmp-" + [guid]::NewGuid().ToString('N').Substring(0, 8)
    [IO.File]::WriteAllBytes($tmpPath, $script:ProfileUtf8.GetBytes($json))
    try {
        [IO.File]::Move($tmpPath, $safePath, $true)
    } catch {
        if ([IO.File]::Exists($tmpPath)) { Remove-Item -LiteralPath $tmpPath -Force -ErrorAction SilentlyContinue }
        throw
    }
}

function Assert-SingleLineProfileValue {
    param([string]$Value, [string]$Field)
    if ($Value -match "[\r\n]") { throw "PROFILE_INVALID_MULTILINE:$Field" }
}

# Acquire-KbIndexLock is private to KbIndex.
function Enter-ProfileLock {
    param([string]$Path)
    & $script:ProfileKbIndex {
        param($Target)
        Acquire-KbIndexLock -TargetPath $Target -TimeoutMs 10000
    } $Path
}

function Read-ProfileSnapshot {
    param([string]$VaultPath)
    $path = Assert-KbLocalPath -Path $VaultPath -MustExist $false
    if (-not [IO.Directory]::Exists([IO.Path]::GetDirectoryName($path))) {
        return Read-ProfileVault -VaultPath $path
    }
    $lock = Enter-ProfileLock -Path $path
    try {
        return Read-ProfileVault -VaultPath $path
    } finally {
        $lock.Dispose()
    }
}

function Get-DfStudioProfiles {
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$VaultPath)

    $vault = Read-ProfileSnapshot -VaultPath $VaultPath
    $safePath = Assert-KbLocalPath -Path $VaultPath -MustExist $false
    return [pscustomobject][ordered]@{
        schemaVersion = 1
        vaultPath     = $safePath
        count         = $vault['profiles'].Count
        profiles      = @($vault['profiles'])
    }
}

function Add-DfStudioProfile {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$VaultPath,
        [Parameter(Mandatory)][string]$Id,
        [Parameter(Mandatory)][string]$ClientName,
        [Parameter(Mandatory)][string]$Provider,
        [Parameter(Mandatory)][string]$GitAuthorName,
        [Parameter(Mandatory)][string]$GitAuthorEmail,
        [string]$SigningKeyRef = '',
        [string]$NdaLevel = 'private-cloud-ai-ok',
        [string]$DefaultTier = 'C2'
    )

    if ($Id -cnotmatch '\A[a-z0-9][a-z0-9-]{1,40}\z') { throw 'PROFILE_INVALID_ID' }
    if ([string]::IsNullOrWhiteSpace($ClientName)) { throw 'PROFILE_CLIENT_REQUIRED' }
    Assert-SingleLineProfileValue $ClientName 'ClientName'
    $provNorm = $Provider.Trim().ToLowerInvariant()
    if ($provNorm -cnotin $script:ValidProviders) { throw 'PROFILE_INVALID_PROVIDER' }

    if ([string]::IsNullOrWhiteSpace($GitAuthorName)) { throw 'PROFILE_AUTHOR_REQUIRED' }
    Assert-SingleLineProfileValue $GitAuthorName 'GitAuthorName'

    if ([string]::IsNullOrWhiteSpace($GitAuthorEmail) -or $GitAuthorEmail -notmatch '\A[^\s@]+@[^\s@]+\.[^\s@]+\z') {
        throw 'PROFILE_INVALID_EMAIL'
    }
    Assert-SingleLineProfileValue $GitAuthorEmail 'GitAuthorEmail'

    if (-not [string]::IsNullOrEmpty($SigningKeyRef)) {
        if ($SigningKeyRef -match 'PRIVATE KEY' -or $SigningKeyRef -match '-----BEGIN') {
            throw 'PROFILE_RAW_KEY_FORBIDDEN'
        }
        Assert-SingleLineProfileValue $SigningKeyRef 'SigningKeyRef'
    }

    if ($NdaLevel -cnotin $script:ValidNdaLevels) { throw 'PROFILE_INVALID_NDA_LEVEL' }
    if ($DefaultTier -cnotin $script:ValidTiers) { throw 'PROFILE_INVALID_TIER' }

    $VaultPath = Assert-KbLocalPath -Path $VaultPath -MustExist $false
    [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($VaultPath))
    $lock = Enter-ProfileLock -Path $VaultPath
    try {
        $vault = Read-ProfileVault -VaultPath $VaultPath
        foreach ($existing in $vault['profiles']) {
            if ([string]$existing['id'] -ceq $Id) {
                throw 'PROFILE_ALREADY_EXISTS'
            }
        }

        $entry = [ordered]@{
            id             = $Id
            clientName     = $ClientName.Trim()
            provider       = $provNorm
            gitAuthorName  = $GitAuthorName.Trim()
            gitAuthorEmail = $GitAuthorEmail.Trim()
            signingKeyRef  = $SigningKeyRef.Trim()
            ndaLevel       = $NdaLevel
            defaultTier    = $DefaultTier
        }
        $vault['profiles'].Add($entry)
        Write-ProfileVaultAtomic -VaultPath $VaultPath -VaultData $vault
    } finally {
        $lock.Dispose()
    }

    return [pscustomobject][ordered]@{
        status  = 'added'
        profile = $entry
    }
}

function Remove-DfStudioProfile {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$VaultPath,
        [Parameter(Mandatory)][string]$Id
    )

    $VaultPath = Assert-KbLocalPath -Path $VaultPath -MustExist $false
    if (-not [IO.Directory]::Exists([IO.Path]::GetDirectoryName($VaultPath))) {
        throw "PROFILE_NOT_FOUND:$Id"
    }
    $lock = Enter-ProfileLock -Path $VaultPath
    try {
        $vault = Read-ProfileVault -VaultPath $VaultPath
        $kept = [Collections.Generic.List[object]]::new()
        $removed = $false
        foreach ($p in $vault['profiles']) {
            if ([string]$p['id'] -ceq $Id) {
                $removed = $true
            } else {
                $kept.Add($p)
            }
        }
        if (-not $removed) { throw "PROFILE_NOT_FOUND:$Id" }
        $vault['profiles'] = $kept
        Write-ProfileVaultAtomic -VaultPath $VaultPath -VaultData $vault
    } finally {
        $lock.Dispose()
    }
    return [pscustomobject][ordered]@{
        status    = 'removed'
        profileId = $Id
    }
}

function Set-ProfileRepositoryFiles {
    param(
        [string]$Repo,
        [string]$ConfigPath,
        [string]$EtalonPath,
        [System.Collections.IDictionary]$Profile
    )

    $transactionId = [guid]::NewGuid().ToString('N')
    $stagedConfig = "$ConfigPath.profile-$transactionId"
    $originalConfig = "$stagedConfig.original"
    $stagedEtalon = "$EtalonPath.tmp-$transactionId"
    $configPublished = $false
    $keepBackup = $false
    $lock = Enter-ProfileLock -Path $ConfigPath
    try {
        $hasEtalon = $true
        try {
            $etalonText = [IO.File]::ReadAllText($EtalonPath, $script:ProfileUtf8)
        } catch [IO.FileNotFoundException] {
            $hasEtalon = $false
        }
        if ($hasEtalon) {
            $etalon = $etalonText | ConvertFrom-Json -AsHashtable -NoEnumerate
            if ($etalon -isnot [Collections.IDictionary]) { throw 'PROFILE_ETALON_INVALID' }
            $etalon['clientName'] = [string]$Profile['clientName']
            $etalon['ndaLevel'] = [string]$Profile['ndaLevel']
            $json = (($etalon | ConvertTo-Json -Depth 8 -WarningAction Stop) -replace "`r`n", "`n").TrimEnd() + "`n"
            [IO.File]::WriteAllText($stagedEtalon, $json, $script:ProfileUtf8)
        }

        $hadConfig = [IO.File]::Exists($ConfigPath)
        if ($hadConfig) {
            [IO.File]::Copy($ConfigPath, $originalConfig)
            [IO.File]::Copy($originalConfig, $stagedConfig)
        }
        $cfgPairs = [ordered]@{
            'user.name'               = [string]$Profile['gitAuthorName']
            'user.email'              = [string]$Profile['gitAuthorEmail']
            'etalon.profile.id'       = [string]$Profile['id']
            'etalon.profile.provider' = [string]$Profile['provider']
            'etalon.profile.nda'      = [string]$Profile['ndaLevel']
        }
        $signingKey = [string]$Profile['signingKeyRef']
        if (-not [string]::IsNullOrWhiteSpace($signingKey)) {
            $cfgPairs['user.signingkey'] = $signingKey
        }
        foreach ($pair in $cfgPairs.GetEnumerator()) {
            $result = Invoke-ProfileGit -WorkingDirectory $Repo -Arguments @('config', '--file', $stagedConfig, $pair.Key, $pair.Value)
            if ($result.ExitCode -ne 0) { throw "PROFILE_GIT_CONFIG_FAILED:$($pair.Key)" }
        }
        if (-not $cfgPairs.Contains('user.signingkey')) {
            $result = Invoke-ProfileGit -WorkingDirectory $Repo -Arguments @('config', '--file', $stagedConfig, '--unset-all', 'user.signingkey')
            if ($result.ExitCode -notin @(0, 5)) { throw 'PROFILE_GIT_CONFIG_FAILED:user.signingkey' }
        }

        # Keep Git's lock until both files are published or the original config is restored.
        [IO.File]::Move($stagedConfig, $ConfigPath, $true)
        $configPublished = $true
        if ($hasEtalon) { [IO.File]::Move($stagedEtalon, $EtalonPath, $true) }
        return $hasEtalon
    } catch {
        $failure = $_
        if ($configPublished) {
            try {
                if ($hadConfig) {
                    [IO.File]::Move($originalConfig, $ConfigPath, $true)
                } else {
                    [IO.File]::Delete($ConfigPath)
                }
            } catch {
                $keepBackup = $hadConfig
                throw "PROFILE_GIT_CONFIG_ROLLBACK_FAILED:$originalConfig"
            }
        }
        throw $failure
    } finally {
        try {
            [IO.File]::Delete($stagedEtalon)
            [IO.File]::Delete("$stagedConfig.lock")
            [IO.File]::Delete($stagedConfig)
            if (-not $keepBackup) { [IO.File]::Delete($originalConfig) }
        } finally {
            $lock.Dispose()
        }
    }
}

function Invoke-DfProfileApply {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$VaultPath,
        [Parameter(Mandatory)][string]$ProfileId,
        [Parameter(Mandatory)][string]$RepoPath,
        [switch]$DryRun
    )

    $repo = Assert-KbLocalPath -Path $RepoPath -MustExist $true
    if (-not [IO.Directory]::Exists($repo)) { throw 'PROFILE_REPO_NOT_DIR' }

    $vault = Read-ProfileSnapshot -VaultPath $VaultPath
    $targetProfile = $null
    foreach ($p in $vault['profiles']) {
        if ([string]$p['id'] -ceq $ProfileId) {
            $targetProfile = $p
            break
        }
    }
    if ($null -eq $targetProfile) { throw "PROFILE_NOT_FOUND:$ProfileId" }

    $insideRes = Invoke-ProfileGit -WorkingDirectory $repo -Arguments @('rev-parse', '--is-inside-work-tree')
    if ($insideRes.ExitCode -ne 0 -or $insideRes.StdOut -cne 'true') {
        throw 'PROFILE_REPO_NOT_GIT'
    }

    $wtCfgRes = Invoke-ProfileGit -WorkingDirectory $repo -Arguments @('config', '--bool', '--get', 'extensions.worktreeConfig')
    $hasWtConfig = ($wtCfgRes.ExitCode -eq 0 -and $wtCfgRes.StdOut -ceq 'true')
    if (-not $hasWtConfig) {
        $gdRes = Invoke-ProfileGit -WorkingDirectory $repo -Arguments @('rev-parse', '--path-format=absolute', '--git-dir')
        $gcdRes = Invoke-ProfileGit -WorkingDirectory $repo -Arguments @('rev-parse', '--path-format=absolute', '--git-common-dir')
        if ($gdRes.ExitCode -eq 0 -and $gcdRes.ExitCode -eq 0 -and $gdRes.StdOut -cne $gcdRes.StdOut) {
            throw 'PROFILE_WORKTREE_CONFIG_REQUIRED'
        }
    }
    $scopeFlag = if ($hasWtConfig) { '--worktree' } else { '--local' }

    $etalonPath = Assert-KbLocalPath -Path (Join-Path $repo '.etalon.json') -MustExist $false
    $hasEtalon = [IO.File]::Exists($etalonPath)

    if (-not $DryRun) {
        $configName = if ($hasWtConfig) { 'config.worktree' } else { 'config' }
        $config = Invoke-ProfileGit -WorkingDirectory $repo -Arguments @('rev-parse', '--path-format=absolute', '--git-path', $configName)
        if ($config.ExitCode -ne 0 -or [string]::IsNullOrWhiteSpace($config.StdOut)) { throw 'PROFILE_GIT_CONFIG_PATH_INVALID' }
        $configPath = Assert-KbLocalPath -Path $config.StdOut -MustExist $false
        $hasEtalon = Set-ProfileRepositoryFiles -Repo $repo -ConfigPath $configPath -EtalonPath $etalonPath -Profile $targetProfile
    }

    return [pscustomobject][ordered]@{
        status        = if ($DryRun) { 'dry_run' } else { 'applied' }
        profileId     = [string]$targetProfile['id']
        repoPath      = $repo
        gitScope      = $scopeFlag
        updatedEtalon = $hasEtalon
        ndaLevel      = [string]$targetProfile['ndaLevel']
    }
}

Export-ModuleMember -Function @(
    'Get-DfStudioProfiles',
    'Add-DfStudioProfile',
    'Remove-DfStudioProfile',
    'Invoke-DfProfileApply'
)
