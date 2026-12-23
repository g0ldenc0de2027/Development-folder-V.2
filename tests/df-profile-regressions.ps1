#Requires -Version 7.6
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

. (Join-Path $PSScriptRoot 'git-fixture-temp.ps1')
$repoRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
Import-Module (Join-Path $repoRoot 'scripts/lib/ProjectFactory.psm1') -Force
Import-Module (Join-Path $repoRoot 'scripts/lib/StudioProfile.psm1') -Force

function Assert-That([bool]$Condition, [string]$Name) {
    if (-not $Condition) { throw "FAIL: $Name" }
    Write-Host "PASS: $Name"
}

function Invoke-ProfileTestGit {
    param([Parameter(Mandatory)][string]$Dir, [Parameter(Mandatory)][string[]]$Arguments)
    $gitExe = (Get-Command git -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
    $utf8NoBom = [Text.UTF8Encoding]::new($false)
    $psi = [Diagnostics.ProcessStartInfo]::new($gitExe)
    $psi.UseShellExecute = $false
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.StandardOutputEncoding = $utf8NoBom
    $psi.StandardErrorEncoding = $utf8NoBom
    foreach ($k in @($psi.Environment.Keys)) {
        if ($k.StartsWith('GIT_', [StringComparison]::OrdinalIgnoreCase)) { $null = $psi.Environment.Remove($k) }
    }
    $psi.Environment['GCM_INTERACTIVE'] = 'never'
    $psi.Environment['LC_ALL'] = 'C'
    foreach ($a in (@('--no-pager', '--no-optional-locks', '-C', $Dir) + $Arguments)) { $psi.ArgumentList.Add($a) }
    $p = [Diagnostics.Process]::Start($psi)
    $out = $p.StandardOutput.ReadToEnd()
    $null = $p.WaitForExit(30000)
    return $out.Trim()
}

$utf8 = [Text.UTF8Encoding]::new($false, $true)
$fixtureRoot = Join-Path ([IO.Path]::GetTempPath()) ('df-profile-' + [guid]::NewGuid().ToString('N'))
New-GitFixtureTempDirectory $fixtureRoot
try {
    $vaultPath = Join-Path $fixtureRoot 'vault/profiles.json'

    # 1. Empty vault lists 0 profiles cleanly
    $initList = Get-DfStudioProfiles -VaultPath $vaultPath
    Assert-That ($initList.count -eq 0) 'Empty profile vault returns 0 entries'

    # 2. Add client profile + read back
    $emailOne = 'dev-acme@' + 'acme.invalid'
    $addRes = Add-DfStudioProfile `
        -VaultPath $vaultPath `
        -Id 'acme-strict' `
        -ClientName 'Acme FinTech' `
        -Provider 'gitlab' `
        -GitAuthorName 'acme-engineer' `
        -GitAuthorEmail $emailOne `
        -SigningKeyRef 'ssh-ed25519:SHA256-testkey' `
        -NdaLevel 'strict-local-only' `
        -DefaultTier 'C3'
    Assert-That ($addRes.status -ceq 'added' -and $addRes.profile.ndaLevel -ceq 'strict-local-only') 'Add-DfStudioProfile persists validated client profile'

    $afterAdd = Get-DfStudioProfiles -VaultPath $vaultPath
    Assert-That ($afterAdd.count -eq 1 -and $afterAdd.profiles[0]['id'] -ceq 'acme-strict') 'Get-DfStudioProfiles enumerates added profile'

    # 3. Duplicate ID rejected
    $dupErr = $false
    try {
        $null = Add-DfStudioProfile -VaultPath $vaultPath -Id 'acme-strict' -ClientName 'X' -Provider 'github' -GitAuthorName 'x' -GitAuthorEmail $emailOne
    } catch { $dupErr = ($_.Exception.Message -ceq 'PROFILE_ALREADY_EXISTS') }
    Assert-That $dupErr 'Add-DfStudioProfile rejects duplicate profile ID'

    # 4. Raw private key in signingKeyRef rejected fail-closed
    $rawPemMarker = '-----BEGIN ' + 'PRIVATE KEY-----'
    $keyErr = $false
    try {
        $null = Add-DfStudioProfile -VaultPath $vaultPath -Id 'bad-key' -ClientName 'X' -Provider 'github' -GitAuthorName 'x' -GitAuthorEmail $emailOne -SigningKeyRef $rawPemMarker
    } catch { $keyErr = ($_.Exception.Message -ceq 'PROFILE_RAW_KEY_FORBIDDEN') }
    Assert-That $keyErr 'Add-DfStudioProfile refuses raw private key material in SigningKeyRef'

    # 5. UNC vault path rejected fail-closed
    $uncErr = $false
    try { $null = Get-DfStudioProfiles -VaultPath '\\fileserver\share\vault.json' } catch { $uncErr = ($_.Exception.Message -ceq 'KB2_INVALID_PATH') }
    Assert-That $uncErr 'StudioProfile blocks UNC VaultPath fail-closed'

    # 6. Apply profile onto isolated New-DfProject repo (-DryRun then live)
    $projParent = Join-Path $fixtureRoot 'repos'
    [void][IO.Directory]::CreateDirectory($projParent)
    $created = New-DfProject `
        -ControlPlaneRoot $repoRoot `
        -Name 'billing-api' `
        -Destination $projParent `
        -Profiles @('py-api') `
        -Tier 'C2' `
        -NdaLevel 'public' `
        -ClientName 'Initial Client'
    $targetRepo = $created.targetDir

    $dryApply = Invoke-DfProfileApply -VaultPath $vaultPath -ProfileId 'acme-strict' -RepoPath $targetRepo -DryRun
    $etalonBefore = [IO.File]::ReadAllText((Join-Path $targetRepo '.etalon.json'), $utf8) | ConvertFrom-Json
    Assert-That ($dryApply.status -ceq 'dry_run' -and $etalonBefore.clientName -ceq 'Initial Client' -and $etalonBefore.ndaLevel -ceq 'public') 'Invoke-DfProfileApply -DryRun leaves .etalon.json untouched'

    $liveApply = Invoke-DfProfileApply -VaultPath $vaultPath -ProfileId 'acme-strict' -RepoPath $targetRepo
    Assert-That ($liveApply.status -ceq 'applied' -and $liveApply.updatedEtalon -and $liveApply.ndaLevel -ceq 'strict-local-only') 'Invoke-DfProfileApply updates repo Git identity and .etalon.json'

    $etalonAfter = [IO.File]::ReadAllText((Join-Path $targetRepo '.etalon.json'), $utf8) | ConvertFrom-Json
    $gitName = Invoke-ProfileTestGit -Dir $targetRepo -Arguments @('config', '--local', '--get', 'user.name')
    $gitEmail = Invoke-ProfileTestGit -Dir $targetRepo -Arguments @('config', '--local', '--get', 'user.email')
    $gitNda = Invoke-ProfileTestGit -Dir $targetRepo -Arguments @('config', '--local', '--get', 'etalon.profile.nda')
    Assert-That ($etalonAfter.clientName -ceq 'Acme FinTech' -and $etalonAfter.ndaLevel -ceq 'strict-local-only' -and
        $gitName -ceq 'acme-engineer' -and $gitEmail -ceq $emailOne -and $gitNda -ceq 'strict-local-only') 'Applied profile configures repo-local Git config and .etalon.json metadata'

    # 6b. Switching to a profile without signingKeyRef unsets stale user.signingkey
    $emailTwo = 'dev-beta@' + 'beta.invalid'
    $null = Add-DfStudioProfile -VaultPath $vaultPath -Id 'beta-nosign' -ClientName 'Beta Labs' -Provider 'github' -GitAuthorName 'beta-dev' -GitAuthorEmail $emailTwo -NdaLevel 'public' -DefaultTier 'C1'
    $null = Invoke-DfProfileApply -VaultPath $vaultPath -ProfileId 'beta-nosign' -RepoPath $targetRepo
    $signingLeft = Invoke-ProfileTestGit -Dir $targetRepo -Arguments @('config', '--local', '--get', 'user.signingkey')
    Assert-That ([string]::IsNullOrWhiteSpace($signingLeft)) 'Invoke-DfProfileApply unsets stale user.signingkey when new profile omits signingKeyRef'

    $passportPath = Join-Path $targetRepo '.etalon.json'
    $configPath = Join-Path $targetRepo '.git/config'
    $passportBefore = [Convert]::ToBase64String([IO.File]::ReadAllBytes($passportPath))
    $gitConfigBefore = [Convert]::ToBase64String([IO.File]::ReadAllBytes($configPath))

    # Windows allows reading this passport, but denies an atomic replacement.
    $passportHandle = [IO.File]::Open($passportPath, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
    $passportWriteFailed = $false
    try {
        $null = Invoke-DfProfileApply -VaultPath $vaultPath -ProfileId 'acme-strict' -RepoPath $targetRepo
    } catch {
        $passportWriteFailed = $true
    } finally {
        $passportHandle.Dispose()
    }
    Assert-That ($passportWriteFailed -and
        [Convert]::ToBase64String([IO.File]::ReadAllBytes($passportPath)) -ceq $passportBefore -and
        [Convert]::ToBase64String([IO.File]::ReadAllBytes($configPath)) -ceq $gitConfigBefore) 'DF-20 passport write failure preserves both files byte for byte'

    $configLock = [IO.File]::Open("$configPath.lock", [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
    $gitWriteFailed = $false
    try {
        $null = Invoke-DfProfileApply -VaultPath $vaultPath -ProfileId 'acme-strict' -RepoPath $targetRepo
    } catch {
        $gitWriteFailed = $true
    } finally {
        $configLock.Dispose()
    }
    Assert-That ($gitWriteFailed -and [IO.File]::Exists("$configPath.lock") -and
        [Convert]::ToBase64String([IO.File]::ReadAllBytes($passportPath)) -ceq $passportBefore -and
        [Convert]::ToBase64String([IO.File]::ReadAllBytes($configPath)) -ceq $gitConfigBefore) 'DF-20 Git lock contention preserves both files and the competing lock'
    [IO.File]::Delete("$configPath.lock")

    $retry = Invoke-DfProfileApply -VaultPath $vaultPath -ProfileId 'acme-strict' -RepoPath $targetRepo
    Assert-That ($retry.status -ceq 'applied') 'DF-20 profile apply can be retried after releasing both locks'

    $null = Invoke-ProfileTestGit -Dir $targetRepo -Arguments @('config', '--local', '--add', 'user.email', 'second@example.invalid')
    $configWithRepeatedEmail = [Convert]::ToBase64String([IO.File]::ReadAllBytes($configPath))
    $passportWithAcme = [Convert]::ToBase64String([IO.File]::ReadAllBytes($passportPath))
    $gitSettingFailed = $false
    try {
        $null = Invoke-DfProfileApply -VaultPath $vaultPath -ProfileId 'beta-nosign' -RepoPath $targetRepo
    } catch {
        $gitSettingFailed = ($_.Exception.Message -ceq 'PROFILE_GIT_CONFIG_FAILED:user.email')
    }
    Assert-That ($gitSettingFailed -and
        [Convert]::ToBase64String([IO.File]::ReadAllBytes($configPath)) -ceq $configWithRepeatedEmail -and
        [Convert]::ToBase64String([IO.File]::ReadAllBytes($passportPath)) -ceq $passportWithAcme) 'DF-20 a Git setting failure discards earlier staged settings'

    $null = Invoke-ProfileTestGit -Dir $targetRepo -Arguments @('config', '--local', '--unset-all', 'user.email')
    [IO.File]::Delete($passportPath)
    $noPassport = Invoke-DfProfileApply -VaultPath $vaultPath -ProfileId 'beta-nosign' -RepoPath $targetRepo
    $noPassportEmail = Invoke-ProfileTestGit -Dir $targetRepo -Arguments @('config', '--local', '--get', 'user.email')
    Assert-That ($noPassport.status -ceq 'applied' -and -not $noPassport.updatedEtalon -and
        $noPassportEmail -ceq $emailTwo -and -not [IO.File]::Exists($passportPath)) 'DF-20 a repository without a passport still accepts Git-only profile application'

    # 6c. Malformed vault JSON throws PROFILE_VAULT_INVALID
    $badVaultPath = Join-Path $fixtureRoot 'bad-vault.json'
    [IO.File]::WriteAllText($badVaultPath, '{"schemaVersion":1,"profiles":"corrupt"}' + "`n", $utf8)
    $badVaultErr = $false
    try { $null = Get-DfStudioProfiles -VaultPath $badVaultPath } catch { $badVaultErr = ($_.Exception.Message -ceq 'PROFILE_VAULT_INVALID') }
    Assert-That $badVaultErr 'Get-DfStudioProfiles rejects malformed vault JSON with PROFILE_VAULT_INVALID'

    # 7. Remove profile cleanly
    $remRes = Remove-DfStudioProfile -VaultPath $vaultPath -Id 'acme-strict'
    $afterRem = Get-DfStudioProfiles -VaultPath $vaultPath
    Assert-That ($remRes.status -ceq 'removed' -and $afterRem.count -eq 1) 'Remove-DfStudioProfile removes entry cleanly'

    # 8. T-235: Catalog Windows env hygiene & unsupportedTargets
    $rawProfCatalog = [IO.File]::ReadAllText((Join-Path $repoRoot 'config/project-profiles.json'), $utf8) | ConvertFrom-Json -AsHashtable
    Assert-That (
        $rawProfCatalog.ContainsKey('windowsEnvHygiene') -and
        $rawProfCatalog['windowsEnvHygiene']['py']['PYTHONDONTWRITEBYTECODE'] -ceq '1' -and
        $rawProfCatalog['windowsEnvHygiene']['go']['GOWORK'] -ceq 'off' -and
        $rawProfCatalog['windowsEnvHygiene']['dotnet']['DOTNET_CLI_TELEMETRY_OPTOUT'] -ceq '1' -and
        $rawProfCatalog['unsupportedTargets']['windows'][0]['code'] -ceq 'BLOCKED_ON_WINDOWS'
    ) 'project-profiles.json defines Windows env hygiene, daemon cleanup hints, and BLOCKED_ON_WINDOWS unsupported targets'
} finally {
    Remove-GitFixtureTempDirectory $fixtureRoot
}
& (Join-Path $PSScriptRoot 'df-readiness-checks.ps1')
& (Get-Process -Id $PID).Path -NoLogo -NoProfile -NonInteractive -File (Join-Path $PSScriptRoot 'df-t492-ps-hardening-checks.ps1')
if ($LASTEXITCODE -ne 0) { throw 'T492_CHECKS_FAILED' }
