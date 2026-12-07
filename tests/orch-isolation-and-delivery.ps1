#Requires -Version 7.6
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $PSScriptRoot
Import-Module (Join-Path $repoRoot 'scripts/lib/ProjectHandover.psm1') -Force

function Assert-That {
    param([bool]$Condition, [string]$Message)
    if (-not $Condition) { throw "FAIL: $Message" }
    Write-Output "PASS: $Message"
}

$setupScript = Join-Path $repoRoot 'scripts/setup-worker-isolation.ps1'

# 1. T-283 Setup isolation refuses T0 on NDA C2/C3 and succeeds in DryRun for T2
$t0Failed = $false
try {
    & pwsh -NoLogo -NoProfile -NonInteractive -File $setupScript -Profile t0 -Tier C2 -DryRun -Json | Out-Null
    if ($LASTEXITCODE -ne 0) { $t0Failed = $true }
} catch { $t0Failed = $true }
Assert-That $t0Failed 'B2 isolation rejects t0/T0 profile case-insensitively on NDA C2 project'

$planJson = (& pwsh -NoLogo -NoProfile -NonInteractive -File $setupScript -Profile T2 -Tier C3 -Backend df_worker -DryRun -Json) | ConvertFrom-Json
Assert-That ($planJson.status -ceq 'DRY_RUN_PLANNED' -and $planJson.administrator -eq $false -and @($planJson.ntfsDenyTargets).Count -ge 5) 'setup-worker-isolation plans df_worker non-admin NTFS DENY ACL cleanly'

# 2. Installed artifact smoke-verify supports both native archiveSha256 and artifacts[].sha256, and fails closed on invalid JSON
$tmpDir = Join-Path ([IO.Path]::GetTempPath()) ("t283-handover-" + [guid]::NewGuid().ToString('N').Substring(0, 8))
[void][IO.Directory]::CreateDirectory($tmpDir)
try {
    $goodSha = 'a' * 64
    $badSha = 'b' * 64
    $manifestPath = Join-Path $tmpDir 'HANDOVER-MANIFEST.json'
    $badJsonPath = Join-Path $tmpDir 'MALFORMED.json'

    ([ordered]@{ schemaVersion = 1; archiveSha256 = $goodSha; artifacts = @([ordered]@{ path = 'app.zip'; sha256 = $goodSha }) } | ConvertTo-Json -Depth 4) | Set-Content -LiteralPath $manifestPath -Encoding utf8NoBOM
    'null' | Set-Content -LiteralPath $badJsonPath -Encoding utf8NoBOM

    $smokeOk = Test-DfInstalledArtifactSmokeVerify -ManifestPath $manifestPath -TestedArtifactSha256 $goodSha -SmokeCommandResult 'PASS'
    $smokeMismatch = Test-DfInstalledArtifactSmokeVerify -ManifestPath $manifestPath -TestedArtifactSha256 $badSha -SmokeCommandResult 'PASS'
    $smokeBadJson = Test-DfInstalledArtifactSmokeVerify -ManifestPath $badJsonPath -TestedArtifactSha256 $goodSha -SmokeCommandResult 'PASS'
    Assert-That ($smokeOk.verified -and -not $smokeMismatch.verified -and $smokeMismatch.reason -ceq 'SMOKE_VERIFY_SHA_MISMATCH' -and -not $smokeBadJson.verified -and $smokeBadJson.reason -ceq 'MANIFEST_JSON_INVALID') 'Installed artifact smoke-verify enforces SHA-256 parity and handles malformed manifests under StrictMode'
} finally {
    Remove-Item -LiteralPath $tmpDir -Recurse -Force -ErrorAction SilentlyContinue
}

# 3. Four-way split forbids timer auto-acceptance, empty SignerIdentity, and unsigned irreversible actions
$timerBlocked = Test-DfFourWayAcceptanceSplit -Stage 'CUSTOMER_ACCEPTED' -OwnerSigned $false -AutoTimerExpired $true
$noSignerBlocked = Test-DfFourWayAcceptanceSplit -Stage 'CUSTOMER_ACCEPTED' -OwnerSigned $true -SignerIdentity '' -ArtifactSha256 ('a' * 64)
$pushBlocked = Test-DfFourWayAcceptanceSplit -Stage 'MERGED' -OwnerSigned $false -IrreversibleAction 'push_main'
$signedOk = Test-DfFourWayAcceptanceSplit -Stage 'CUSTOMER_ACCEPTED' -OwnerSigned $true -SignerIdentity 'owner@local' -ArtifactSha256 ('a' * 64)
Assert-That (-not $timerBlocked.allowed -and $timerBlocked.reason -ceq 'TIMER_AUTO_ACCEPTANCE_FORBIDDEN') 'Four-way split forbids timer auto-acceptance'
Assert-That (-not $noSignerBlocked.allowed -and $noSignerBlocked.reason -ceq 'OWNER_SIGNATURE_REQUIRED') 'Four-way split requires signer identity and artifact SHA'
Assert-That (-not $pushBlocked.allowed -and $pushBlocked.reason -ceq 'OWNER_SIGNATURE_REQUIRED') 'Four-way split blocks unsigned irreversible push_main'
Assert-That $signedOk.allowed 'Owner-signed CUSTOMER_ACCEPTED with identity and digest succeeds cleanly'
