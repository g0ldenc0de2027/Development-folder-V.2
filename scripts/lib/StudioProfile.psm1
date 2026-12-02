#Requires -Version 7.6
Set-StrictMode -Version Latest

Import-Module (Join-Path $PSScriptRoot 'KbIndex.psm1') -Force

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

    foreach ($a in (@('--no-pager', '--no-optional-locks', '-C', $WorkingDirectory) + $Arguments)) {
        $psi.ArgumentList.Add($a)
    }

    $p = [Diagnostics.Process]::Start($psi)
    $out = $p.StandardOutput.ReadToEnd()
    $err = $p.StandardError.ReadToEnd()
    if (-not $p.WaitForExit(30000)) {
        try { if (-not $p.HasExited) { $p.Kill($true) } } catch {}
        throw 'PROFILE_GIT_TIMEOUT'
    }
    return [pscustomobject]@{
        ExitCode = $p.ExitCode
        StdOut   = $out.Trim()
        StdErr   = $err.Trim()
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
    $raw = [IO.File]::ReadAllText($safePath, $script:ProfileUtf8) | ConvertFrom-Json -AsHashtable
    if ($null -eq $raw -or [int]$raw['schemaVersion'] -ne 1) {
        throw 'PROFILE_VAULT_INVALID'
    }
    $list = [Collections.Generic.List[object]]::new()
    foreach ($p in @($raw['profiles'])) {
        if ($null -ne $p) { $list.Add($p) }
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

function Get-DfStudioProfiles {
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$VaultPath)

    $vault = Read-ProfileVault -VaultPath $VaultPath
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
    return [pscustomobject][ordered]@{
        status    = 'removed'
        profileId = $Id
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

    $vault = Read-ProfileVault -VaultPath $VaultPath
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
    $scopeFlag = if ($wtCfgRes.ExitCode -eq 0 -and $wtCfgRes.StdOut -ceq 'true') { '--worktree' } else { '--local' }

    $etalonPath = Join-Path $repo '.etalon.json'
    $hasEtalon = [IO.File]::Exists($etalonPath)

    if (-not $DryRun) {
        $cfgPairs = @(
            @('user.name', [string]$targetProfile['gitAuthorName']),
            @('user.email', [string]$targetProfile['gitAuthorEmail']),
            @('etalon.profile.id', [string]$targetProfile['id']),
            @('etalon.profile.provider', [string]$targetProfile['provider']),
            @('etalon.profile.nda', [string]$targetProfile['ndaLevel'])
        )
        if (-not [string]::IsNullOrWhiteSpace([string]$targetProfile['signingKeyRef'])) {
            $cfgPairs += ,@('user.signingkey', [string]$targetProfile['signingKeyRef'])
        }
        foreach ($pair in $cfgPairs) {
            $setRes = Invoke-ProfileGit -WorkingDirectory $repo -Arguments @('config', $scopeFlag, $pair[0], $pair[1])
            if ($setRes.ExitCode -ne 0) { throw ("PROFILE_GIT_CONFIG_FAILED:" + $pair[0]) }
        }

        if ($hasEtalon) {
            $etalon = [IO.File]::ReadAllText($etalonPath, $script:ProfileUtf8) | ConvertFrom-Json -AsHashtable
            $etalon['clientName'] = [string]$targetProfile['clientName']
            $etalon['ndaLevel'] = [string]$targetProfile['ndaLevel']
            $eJson = (($etalon | ConvertTo-Json -Depth 8) -replace "`r`n", "`n").TrimEnd() + "`n"
            $eTmp = "$etalonPath.tmp-" + [guid]::NewGuid().ToString('N').Substring(0, 8)
            [IO.File]::WriteAllBytes($eTmp, $script:ProfileUtf8.GetBytes($eJson))
            try {
                [IO.File]::Move($eTmp, $etalonPath, $true)
            } catch {
                if ([IO.File]::Exists($eTmp)) { Remove-Item -LiteralPath $eTmp -Force -ErrorAction SilentlyContinue }
                throw
            }
        }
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
