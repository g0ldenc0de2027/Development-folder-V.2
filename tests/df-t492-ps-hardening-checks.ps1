#Requires -Version 7.6
param(
    [string]$V2Root,
    [string]$TempRoot
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$utf8 = [Text.UTF8Encoding]::new($false, $true)
$script:Passed = 0
$script:Failed = 0
$repoRoot = if ($V2Root) { (Resolve-Path -LiteralPath $V2Root).Path } else { (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path }

function Assert-Check([bool]$Ok, [string]$Name) {
    if ($Ok) { $script:Passed++; Write-Host "PASS: $Name" }
    else { $script:Failed++; Write-Host "FAIL: $Name" }
}
function Assert-ThrowsCode([scriptblock]$Action, [string]$Code, [string]$Name) {
    $msg = ''
    try { & $Action | Out-Null } catch { $msg = $_.Exception.Message }
    Assert-Check ($msg -ceq $Code -or $msg.StartsWith("${Code}:")) "$Name (got: $msg)"
}
function Invoke-FastGit([string]$Dir, [string[]]$Arguments) {
    $git = (Get-Command git -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
    $psi = [Diagnostics.ProcessStartInfo]::new($git)
    $psi.WorkingDirectory = $Dir
    $psi.UseShellExecute = $false
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    foreach ($k in @($psi.Environment.Keys)) {
        if ($k.StartsWith('GIT_', [StringComparison]::OrdinalIgnoreCase)) { $null = $psi.Environment.Remove($k) }
    }
    $psi.Environment['GCM_INTERACTIVE'] = 'never'
    $psi.Environment['LC_ALL'] = 'C'
    foreach ($a in $Arguments) { $psi.ArgumentList.Add($a) }
    $p = [Diagnostics.Process]::Start($psi)
    try {
        $outTask = $p.StandardOutput.ReadToEndAsync()
        $errTask = $p.StandardError.ReadToEndAsync()
        if (-not $p.WaitForExit(30000)) { throw 'TEST_GIT_TIMEOUT' }
        $out = $outTask.GetAwaiter().GetResult()
        $null = $errTask.GetAwaiter().GetResult()
        return $out.Trim()
    } finally { $p.Dispose() }
}
function Get-FunctionAstText([string]$Path, [string]$Name) {
    $tokens = $null
    $errors = $null
    $ast = [Management.Automation.Language.Parser]::ParseFile($Path, [ref]$tokens, [ref]$errors)
    if ($errors.Count -gt 0) { throw "PARSE_ERROR:$Path" }
    $fn = @($ast.FindAll({
        param($node)
        $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -ceq $Name
    }, $true)) | Select-Object -First 1
    if ($null -eq $fn) { throw "FUNCTION_NOT_FOUND:$Name" }
    return $fn.Extent.Text
}

Import-Module (Join-Path $repoRoot 'scripts/lib/StudioSigning.psm1') -Force
Import-Module (Join-Path $repoRoot 'scripts/lib/StudioProfile.psm1') -Force
Import-Module (Join-Path $repoRoot 'scripts/lib/DepsAudit.psm1') -Force
Import-Module (Join-Path $repoRoot 'scripts/lib/DfCliHelpers.psm1') -Force -DisableNameChecking
Import-Module (Join-Path $repoRoot 'scripts/lib/ProjectForecast.psm1') -Force

$baseTemp = if (-not [string]::IsNullOrWhiteSpace($TempRoot)) {
    if (-not [IO.Directory]::Exists($TempRoot)) { [void][IO.Directory]::CreateDirectory($TempRoot) }
    (Resolve-Path -LiteralPath $TempRoot).Path
} else { [IO.Path]::GetTempPath() }
$fixtureRoot = Join-Path $baseTemp ('df-t492-' + [guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($fixtureRoot)

try {
    # PS-P2-1: owner-only private key ACL (including -Force) and signature version/schema guards
    $keysDir = Join-Path $fixtureRoot 'p21/keys'
    $kp = New-DfSigningKeyPair -OutDir $keysDir -KeyId 't492-key'
    $kpForce = New-DfSigningKeyPair -OutDir $keysDir -KeyId 't492-key' -Force
    $ownerOnly = $false
    if ($IsWindows) {
        $allowed = @([Security.Principal.WindowsIdentity]::GetCurrent().User.Value, 'S-1-5-18')
        $acl = Get-Acl -LiteralPath $kpForce.privateKeyPath
        $extraRules = @($acl.Access | Where-Object {
            $_.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value -cnotin $allowed
        })
        $ownerOnly = ($acl.AreAccessRulesProtected -and $extraRules.Count -eq 0)
    } else {
        $mode = [IO.File]::GetUnixFileMode($kpForce.privateKeyPath)
        $forbidden = [IO.UnixFileMode]::GroupRead -bor [IO.UnixFileMode]::GroupWrite -bor
            [IO.UnixFileMode]::GroupExecute -bor [IO.UnixFileMode]::OtherRead -bor
            [IO.UnixFileMode]::OtherWrite -bor [IO.UnixFileMode]::OtherExecute
        $ownerOnly = (($mode -band $forbidden) -eq 0)
    }
    Assert-Check ($kp.status -ceq 'created' -and $kpForce.status -ceq 'created' -and
        $kpForce.keyFingerprintSha256 -cmatch '\A[0-9a-f]{64}\z' -and $ownerOnly) 'PS-P2-1: New-DfSigningKeyPair creates owner-only key and works with -Force'

    $art = Join-Path $fixtureRoot 'p21/artifact.bin'
    [IO.File]::WriteAllBytes($art, $utf8.GetBytes("T-492 payload`n"))
    $sig = New-DfArtifactSignature -ArtifactPath $art -PrivateKeyPath $kpForce.privateKeyPath -Signer 't492'
    Assert-Check ((Test-DfArtifactSignature -ArtifactPath $art -SignaturePath $sig.signaturePath).status -ceq 'pass') 'PS-P2-1: baseline signature verification passes'
    foreach ($pv in @(3, 999)) {
        $mut = [IO.File]::ReadAllText($sig.signaturePath, $utf8) | ConvertFrom-Json -AsHashtable
        $mut['payloadVersion'] = $pv
        $mutPath = Join-Path $fixtureRoot "p21/payload-$pv.sig.json"
        [IO.File]::WriteAllText($mutPath, ($mut | ConvertTo-Json -Depth 6), $utf8)
        Assert-ThrowsCode { Test-DfArtifactSignature -ArtifactPath $art -SignaturePath $mutPath } 'SIGNING_UNSUPPORTED_PAYLOAD_VERSION' "PS-P2-1: payloadVersion=$pv rejected"
    }
    $badSchema = [IO.File]::ReadAllText($sig.signaturePath, $utf8) | ConvertFrom-Json -AsHashtable
    $badSchema['schemaVersion'] = 99
    $schemaPath = Join-Path $fixtureRoot 'p21/schema99.sig.json'
    [IO.File]::WriteAllText($schemaPath, ($badSchema | ConvertTo-Json -Depth 6), $utf8)
    $schemaMsg = ''
    try { $null = Test-DfArtifactSignature -ArtifactPath $art -SignaturePath $schemaPath } catch { $schemaMsg = $_.Exception.Message }
    Assert-Check ($schemaMsg -cmatch '^SIGNING_(SIGNATURE_INVALID_JSON|UNSUPPORTED_SCHEMA_VERSION)') "PS-P2-1: schemaVersion=99 rejected ($schemaMsg)"
    foreach ($pair in @(@{ name = 'null-json'; raw = 'null' }, @{ name = 'array-payloadVersion'; raw = ($badSchema | ForEach-Object { $_['schemaVersion'] = 1; $_['payloadVersion'] = @(2); $_ } | ConvertTo-Json -Depth 6) })) {
        $pBad = Join-Path $fixtureRoot "p21/$($pair.name).sig.json"
        [IO.File]::WriteAllText($pBad, [string]$pair.raw, $utf8)
        Assert-ThrowsCode { Test-DfArtifactSignature -ArtifactPath $art -SignaturePath $pBad } 'SIGNING_SIGNATURE_INVALID_JSON' "PS-P2-1: $($pair.name) rejected"
    }

    # PS-P2-2: vault lock serialization and bounded recovery from stale .lock files
    $vault = Join-Path $fixtureRoot 'p22/vault/profiles.json'
    [void][IO.Directory]::CreateDirectory((Split-Path -Parent $vault))
    $email = 't492@' + 'example.invalid'
    [IO.File]::WriteAllText("$vault.lock", 'stale-vault-lock', $utf8)
    $add = Add-DfStudioProfile -VaultPath $vault -Id 't492-acme' -ClientName 'Acme' -Provider 'github' -GitAuthorName 't492-dev' -GitAuthorEmail $email
    Assert-Check ($add.status -ceq 'added' -and -not [IO.File]::Exists("$vault.lock")) 'PS-P2-2: Add-DfStudioProfile works under vault lock and releases it'
    [IO.File]::WriteAllText("$vault.lock", 'stale-vault-lock', $utf8)
    $rem = Remove-DfStudioProfile -VaultPath $vault -Id 't492-acme'
    Assert-Check ($rem.status -ceq 'removed' -and -not [IO.File]::Exists("$vault.lock")) 'PS-P2-2: Remove-DfStudioProfile works under vault lock and releases it'
    $missingVaultDir = Join-Path $fixtureRoot 'p22/nonexistent-dir'
    $missingVault = Join-Path $missingVaultDir 'profiles.json'
    Assert-ThrowsCode { Remove-DfStudioProfile -VaultPath $missingVault -Id 'ghost' } 'PROFILE_NOT_FOUND' 'PS-P2-2: Remove-DfStudioProfile missing dir throws PROFILE_NOT_FOUND'
    Assert-Check (-not [IO.Directory]::Exists($missingVaultDir)) 'PS-P2-2: Remove-DfStudioProfile does not create missing parent dir'

    $null = Add-DfStudioProfile -VaultPath $vault -Id 't492-beta' -ClientName 'Beta' -Provider 'github' -GitAuthorName 't492-beta' -GitAuthorEmail $email
    $repo = Join-Path $fixtureRoot 'p22/repo'
    [void][IO.Directory]::CreateDirectory($repo)
    $null = Invoke-FastGit -Dir $repo -Arguments @('init', '-q')
    [IO.File]::WriteAllText((Join-Path $repo '.etalon.json'), '{"schemaVersion":1,"name":"t492"}' + "`n", $utf8)
    $configPath = Join-Path $repo '.git/config'
    [IO.File]::WriteAllText("$configPath.lock", 'stale-config-lock', $utf8)
    $sw = [Diagnostics.Stopwatch]::StartNew()
    $apply = Invoke-DfProfileApply -VaultPath $vault -ProfileId 't492-beta' -RepoPath $repo
    $sw.Stop()
    $gitName = Invoke-FastGit -Dir $repo -Arguments @('config', '--local', '--get', 'user.name')
    Assert-Check ($apply.status -ceq 'applied' -and $gitName -ceq 't492-beta' -and $sw.ElapsedMilliseconds -lt 15000) "PS-P2-2: stale config .lock does not hang Set-ProfileRepositoryFiles ($($sw.ElapsedMilliseconds) ms)"

    # PS-P2-3: Dockerfile ARG resolution / root USER and async stdout+stderr drain AST
    $mkDocker = { param($Dir, [string[]]$Lines)
        [void][IO.Directory]::CreateDirectory($Dir)
        [IO.File]::WriteAllText((Join-Path $Dir '.dockerignore'), "*`n", $utf8)
        [IO.File]::WriteAllText((Join-Path $Dir 'Dockerfile'), (($Lines -join "`n") + "`n"), $utf8)
    }
    $unresDir = Join-Path $fixtureRoot 'p23/unresolved'
    & $mkDocker $unresDir @('ARG BASE_IMAGE', 'FROM ${BASE_IMAGE}', 'USER 00')
    $unresCodes = @((Invoke-DfDepsAudit -ProjectRoot $unresDir).findings | ForEach-Object { [string]$_['code'] })
    Assert-Check (($unresCodes -ccontains 'DEPS_DOCKER_UNRESOLVED_BASE_IMAGE') -and ($unresCodes -ccontains 'DEPS_DOCKER_ROOT_USER')) 'PS-P2-3: FROM ${...} unresolved and USER 00 flagged'

    $rootDir = Join-Path $fixtureRoot 'p23/root00'
    & $mkDocker $rootDir @('ARG BASE=mcr.microsoft.com/dotnet/runtime:8.0', 'FROM ${BASE}', 'USER 00:00')
    $rootCodes = @((Invoke-DfDepsAudit -ProjectRoot $rootDir).findings | ForEach-Object { [string]$_['code'] })
    Assert-Check (($rootCodes -ccontains 'DEPS_DOCKER_ROOT_USER') -and ($rootCodes -cnotcontains 'DEPS_DOCKER_UNRESOLVED_BASE_IMAGE') -and ($rootCodes -cnotcontains 'DEPS_DOCKER_FLOATING_TAG')) 'PS-P2-3: ARG default resolves FROM and USER 00:00 flagged as root'

    $okDir = Join-Path $fixtureRoot 'p23/ok'
    & $mkDocker $okDir @('ARG BASE=mcr.microsoft.com/dotnet/runtime:8.0', 'FROM ${BASE}', 'USER app:app')
    $okCodes = @((Invoke-DfDepsAudit -ProjectRoot $okDir).findings | ForEach-Object { [string]$_['code'] })
    Assert-Check (($okCodes -cnotcontains 'DEPS_DOCKER_UNRESOLVED_BASE_IMAGE') -and ($okCodes -cnotcontains 'DEPS_DOCKER_ROOT_USER') -and ($okCodes -cnotcontains 'DEPS_DOCKER_FLOATING_TAG')) 'PS-P2-3: resolved FROM and non-root USER produce no false positives'

    $edgeDocker = Join-Path $fixtureRoot 'p23/edges'
    & $mkDocker $edgeDocker @('ARG TAG', 'FROM alpine:$TAG', 'ARG UID=0', 'USER ${UID}')
    $edgeCodes = @((Invoke-DfDepsAudit -ProjectRoot $edgeDocker).findings | ForEach-Object { [string]$_['code'] })
    Assert-Check (($edgeCodes -ccontains 'DEPS_DOCKER_UNRESOLVED_BASE_IMAGE') -and ($edgeCodes -ccontains 'DEPS_DOCKER_ROOT_USER')) 'PS-P2-3: unbraced FROM $TAG and USER ${UID} (0) flagged'

    $cycleDocker = Join-Path $fixtureRoot 'p23/cycle'
    & $mkDocker $cycleDocker @('ARG X=${X}${X}', 'FROM ${X}', 'USER +0')
    $cycleCodes = @((Invoke-DfDepsAudit -ProjectRoot $cycleDocker).findings | ForEach-Object { [string]$_['code'] })
    Assert-Check (($cycleCodes -ccontains 'DEPS_DOCKER_UNRESOLVED_BASE_IMAGE') -and ($cycleCodes -ccontains 'DEPS_DOCKER_ROOT_USER')) 'PS-P2-3: self-referencing ARG capped and USER +0 flagged'

    $scopeDocker = Join-Path $fixtureRoot 'p23/scope'
    & $mkDocker $scopeDocker @('ARG BASE=mcr.microsoft.com/dotnet/runtime:8.0', 'FROM ${BASE} AS build', 'ARG BASE=alpine:latest', 'FROM ${BASE}', 'USER app:app')
    $scopeCodes = @((Invoke-DfDepsAudit -ProjectRoot $scopeDocker).findings | ForEach-Object { [string]$_['code'] })
    Assert-Check (($scopeCodes -cnotcontains 'DEPS_DOCKER_FLOATING_TAG') -and ($scopeCodes -cnotcontains 'DEPS_DOCKER_UNRESOLVED_BASE_IMAGE')) 'PS-P2-3: stage-local ARG does not overwrite global FROM ARG'

    $digestDocker = Join-Path $fixtureRoot 'p23/digest'
    $digestVal = 'sha256:' + ('a' * 64)
    & $mkDocker $digestDocker @("FROM alpine@$digestVal", 'USER app:app')
    $sbomDigest = New-DfSbom -ProjectRoot $digestDocker -Mode 'declarative-inventory'
    $cDigest = @($sbomDigest.sbom.components | Where-Object { $_['type'] -ceq 'container' })
    Assert-Check ($cDigest.Count -eq 1 -and $cDigest[0]['name'] -ceq 'alpine' -and $cDigest[0]['version'] -ceq $digestVal) 'PS-P2-3: digest-pinned FROM splits on @ before :'

    foreach ($target in @(
        @{ Name = 'Invoke-TfGit'; Rel = 'scripts/lib/TemplateFeedback.psm1' },
        @{ Name = 'New-DfSbom'; Rel = 'scripts/lib/DepsAudit.psm1' },
        @{ Name = 'Get-TrivyDbMetadata'; Rel = 'scripts/lib/DepsVulnScanner.ps1' }
    )) {
        $fnText = Get-FunctionAstText -Path (Join-Path $repoRoot $target.Rel) -Name $target.Name
        Assert-Check ($fnText -cmatch 'StandardOutput\s*\.\s*ReadToEndAsync') "PS-P2-3 AST: $($target.Name) drains stdout with ReadToEndAsync"
        Assert-Check ($fnText -cmatch 'StandardError\s*\.\s*ReadToEndAsync') "PS-P2-3 AST: $($target.Name) drains stderr with ReadToEndAsync"
        Assert-Check ($fnText -cmatch 'WaitForExit') "PS-P2-3 AST: $($target.Name) bounds WaitForExit"
        Assert-Check ($fnText -cnotmatch '\$null\s*=\s*\[Threading\.Tasks\.Task\]::WaitAll') "PS-P2-3 AST: $($target.Name) checks WaitAll return bool"
    }

    # PS-P2-4: finite non-negative forecast metrics
    $now = [DateTimeOffset]::UtcNow
    foreach ($bad in @(-1, [double]::NaN, [double]::PositiveInfinity, [double]::NegativeInfinity)) {
        $tag = [string]$bad
        Assert-ThrowsCode { Get-ProjectDoraAiMetrics -Events @([pscustomobject]@{ at = $now; kind = 'deploy'; leadTimeHours = $bad }) } 'PROJECT_FORECAST_INVALID_INPUT' "PS-P2-4: leadTimeHours=$tag rejected"
        Assert-ThrowsCode { Get-ProjectDoraAiMetrics -Events @([pscustomobject]@{ at = $now; kind = 'deploy'; recoveryHours = $bad }) } 'PROJECT_FORECAST_INVALID_INPUT' "PS-P2-4: recoveryHours=$tag rejected"
        Assert-ThrowsCode { Get-ProjectDoraAiMetrics -Events @([pscustomobject]@{ at = $now; kind = 'pr'; generationHours = $bad }) } 'PROJECT_FORECAST_INVALID_INPUT' "PS-P2-4: generationHours=$tag rejected"
        Assert-ThrowsCode { Get-ProjectGovernanceMetrics -Events @([pscustomobject]@{ kind = 'review'; ownerMinutes = $bad }) } 'PROJECT_FORECAST_INVALID_INPUT' "PS-P2-4: ownerMinutes=$tag rejected"
        Assert-ThrowsCode { & (Get-Module ProjectForecast) { param($v) Get-ForecastMedianValue -Values @($v) } $bad } 'PROJECT_FORECAST_INVALID_INPUT' "PS-P2-4: Get-ForecastMedianValue=$tag rejected"
    }

    Assert-ThrowsCode { Get-ProjectDoraAiMetrics -Events @([pscustomobject]@{ at = $now; kind = 'pr'; generationHours = 1e308 }, [pscustomobject]@{ at = $now; kind = 'pr'; generationHours = 1e308 }) } 'PROJECT_FORECAST_INVALID_INPUT' 'PS-P2-4: generationHours sum overflow rejected'
    $bigMed = & (Get-Module ProjectForecast) { Get-ForecastMedianValue -Values @(1e308, 1e308) }
    Assert-Check ([double]::IsFinite($bigMed) -and $bigMed -eq 1e308) 'PS-P2-4: Get-ForecastMedianValue avoids sum overflow on finite max values'

    # PS-P2-5: Parse-CliTokens missing option value vs negative numbers
    $flagSets = @{ SwitchFlags = @('Json'); ValueFlags = @('ProjectRoot', 'Id', 'Delta', 'BaseRef') }
    Assert-ThrowsCode { Parse-CliTokens -Tokens @('-ProjectRoot', '-Json') @flagSets } 'DF_MISSING_OPTION_VALUE' 'PS-P2-5: -ProjectRoot -Json rejected'
    Assert-ThrowsCode { Parse-CliTokens -Tokens @('-ProjectRoot', '--Id', 'foo') @flagSets } 'DF_MISSING_OPTION_VALUE' 'PS-P2-5: -ProjectRoot --Id foo rejected'
    Assert-ThrowsCode { Parse-CliTokens -Tokens @('-BaseRef', '--') @flagSets } 'DF_MISSING_OPTION_VALUE' 'PS-P2-5: -BaseRef -- rejected'
    Assert-ThrowsCode { Parse-CliTokens -Tokens @('-BaseRef', '-Json') @flagSets } 'DF_MISSING_OPTION_VALUE' 'PS-P2-5: -BaseRef -Json rejected'
    $parsed = Parse-CliTokens -Tokens @('-Delta', '-12.5', '-Json') @flagSets
    Assert-Check ($parsed.Values['Delta'] -ceq '-12.5' -and $parsed.Switches['Json']) 'PS-P2-5: -Delta -12.5 accepted'
    $parsedSci = Parse-CliTokens -Tokens @('-Delta', '-1e3') @flagSets
    $parsedDot = Parse-CliTokens -Tokens @('-Delta', '-.5') @flagSets
    Assert-Check ($parsedSci.Values['Delta'] -ceq '-1e3' -and $parsedDot.Values['Delta'] -ceq '-.5') 'PS-P2-5: -1e3 and -.5 accepted'

    # LOC guard
    foreach ($name in @('TemplateFeedback.psm1', 'DepsAudit.psm1', 'StudioSigning.psm1', 'StudioProfile.psm1', 'ProjectForecast.psm1', 'DfCliHelpers.psm1')) {
        $loc = [IO.File]::ReadAllLines((Join-Path $repoRoot "scripts/lib/$name")).Length
        Assert-Check ($loc -le 1500) "LOC guard: $name is $loc <= 1500"
    }
} catch {
    $script:Failed++
    Write-Host "FAIL: unexpected exception: $($_.Exception.Message)"
} finally {
    if ([IO.Directory]::Exists($fixtureRoot)) {
        $full = [IO.Path]::GetFullPath($fixtureRoot)
        $allowedRoot = ([IO.Path]::GetFullPath($baseTemp)).TrimEnd([IO.Path]::DirectorySeparatorChar) + [IO.Path]::DirectorySeparatorChar
        if ($full.StartsWith($allowedRoot, [StringComparison]::OrdinalIgnoreCase) -and
            ((Get-Item -LiteralPath $full -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0) {
            Remove-Item -LiteralPath $full -Recurse -Force -ErrorAction SilentlyContinue
        }
    }
}

Write-Host ("SUMMARY: passed={0} failed={1}" -f $script:Passed, $script:Failed)
if ($script:Failed -gt 0) { exit 1 }
