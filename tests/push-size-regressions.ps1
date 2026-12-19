#Requires -Version 7.6
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

. (Join-Path $PSScriptRoot 'git-fixture-temp.ps1')

function Assert-That([bool]$Condition, [string]$Name) {
    if (-not $Condition) { throw "FAIL: $Name" }
    Write-Host "PASS: $Name"
}

function Invoke-SizeGit {
    param([Parameter(Mandatory)][string]$Dir, [Parameter(Mandatory)][string[]]$Args, [Parameter(Mandatory)][string]$EmptyCfg)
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
    $psi.Environment['GIT_CONFIG_NOSYSTEM'] = '1'
    $psi.Environment['GIT_CONFIG_GLOBAL'] = $EmptyCfg
    $psi.Environment['GCM_INTERACTIVE'] = 'never'
    $psi.Environment['LC_ALL'] = 'C'
    foreach ($a in (@('-C', $Dir) + $Args)) { $psi.ArgumentList.Add($a) }
    $p = [Diagnostics.Process]::Start($psi)
    $out = $p.StandardOutput.ReadToEnd()
    $err = $p.StandardError.ReadToEnd()
    $null = $p.WaitForExit(30000)
    if ($p.ExitCode -ne 0) { throw "GIT_FAILED ($($Args -join ' ')): $err" }
    return $out.Trim()
}

$repoRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$verifyScript = (Resolve-Path -LiteralPath (Join-Path $repoRoot 'scripts/verify-push-size.ps1')).Path
$prePushHook = [IO.File]::ReadAllText((Join-Path $repoRoot '.githooks/pre-push'))
$emptyCfg = (Resolve-Path -LiteralPath (Join-Path $repoRoot 'config/git-empty.config')).Path
$utf8 = [Text.UTF8Encoding]::new($false, $true)

# 1. Pre-push hook invokes verify-push-size.ps1 before quality-gate.ps1
$sizeIdx = $prePushHook.IndexOf('verify-push-size.ps1', [StringComparison]::Ordinal)
$gateIdx = $prePushHook.LastIndexOf('quality-gate.ps1', [StringComparison]::Ordinal)
Assert-That ($sizeIdx -gt 0 -and $gateIdx -gt $sizeIdx) '.githooks/pre-push enforces verify-push-size.ps1 before quality-gate.ps1'

$fixtureRoot = Join-Path ([IO.Path]::GetTempPath()) ('df-push-size-' + [guid]::NewGuid().ToString('N'))
New-GitFixtureTempDirectory $fixtureRoot
try {
    $repo = Join-Path $fixtureRoot 'repo'
    [void][IO.Directory]::CreateDirectory($repo)
    $null = Invoke-SizeGit -Dir $repo -Args @('init', '--initial-branch=main') -EmptyCfg $emptyCfg
    $null = Invoke-SizeGit -Dir $repo -Args @('config', 'user.name', 'g0ldenc0de2027') -EmptyCfg $emptyCfg
    $null = Invoke-SizeGit -Dir $repo -Args @('config', 'user.email', ('351911852+g0ldenc0de2027@' + 'users.noreply.github.com')) -EmptyCfg $emptyCfg

    [IO.File]::WriteAllText((Join-Path $repo 'README.md'), "# Clean baseline`n", $utf8)
    $null = Invoke-SizeGit -Dir $repo -Args @('add', 'README.md') -EmptyCfg $emptyCfg
    $null = Invoke-SizeGit -Dir $repo -Args @('commit', '-m', 'base') -EmptyCfg $emptyCfg
    $baseSha = Invoke-SizeGit -Dir $repo -Args @('rev-parse', 'HEAD') -EmptyCfg $emptyCfg

    # 2. Clean commit passes
    [IO.File]::WriteAllText((Join-Path $repo 'app.ts'), "export const ok = true;`n", $utf8)
    $null = Invoke-SizeGit -Dir $repo -Args @('add', 'app.ts') -EmptyCfg $emptyCfg
    $null = Invoke-SizeGit -Dir $repo -Args @('commit', '-m', 'clean change') -EmptyCfg $emptyCfg
    $cleanSha = Invoke-SizeGit -Dir $repo -Args @('rev-parse', 'HEAD') -EmptyCfg $emptyCfg

    $passOut = & $verifyScript -RepositoryRoot $repo -PushRange "$baseSha..$cleanSha" -Json | ConvertFrom-Json
    Assert-That ($passOut.status -ceq 'pass' -and $passOut.blobCount -eq 1) 'verify-push-size passes clean commit range'

    # 3. Single blob exceeding MaxBlobBytes fails closed
    $bigBytes = [byte[]]::new(2048)
    for ($i = 0; $i -lt $bigBytes.Length; $i++) { $bigBytes[$i] = 65 }
    [IO.File]::WriteAllBytes((Join-Path $repo 'big.txt'), $bigBytes)
    $null = Invoke-SizeGit -Dir $repo -Args @('add', 'big.txt') -EmptyCfg $emptyCfg
    $null = Invoke-SizeGit -Dir $repo -Args @('commit', '-m', 'oversized blob') -EmptyCfg $emptyCfg
    $bigSha = Invoke-SizeGit -Dir $repo -Args @('rev-parse', 'HEAD') -EmptyCfg $emptyCfg

    $blobErr = ''
    try { $null = & $verifyScript -RepositoryRoot $repo -PushRange "$cleanSha..$bigSha" -MaxBlobBytes 1024 -MaxTotalBytes 8192 } catch { $blobErr = $_.Exception.Message }
    Assert-That ($blobErr.StartsWith('PUSH_SIZE_BLOB_TOO_LARGE:big.txt:')) 'verify-push-size rejects single blob exceeding MaxBlobBytes'

    # 4. Aggregate outgoing blobs exceeding MaxTotalBytes fail closed
    $totalErr = ''
    try { $null = & $verifyScript -RepositoryRoot $repo -PushRange "$baseSha..$bigSha" -MaxBlobBytes 4096 -MaxTotalBytes 2000 } catch { $totalErr = $_.Exception.Message }
    Assert-That ($totalErr.StartsWith('PUSH_SIZE_TOTAL_TOO_LARGE:')) 'verify-push-size rejects aggregate outgoing bytes exceeding MaxTotalBytes'

    # 5. Forbidden artifacts (.sqlite, .pem, .zip) fail closed
    foreach ($artName in @('dump.sqlite', 'secret.pem', 'bundle.zip')) {
        $artHeadBefore = Invoke-SizeGit -Dir $repo -Args @('rev-parse', 'HEAD') -EmptyCfg $emptyCfg
        [IO.File]::WriteAllText((Join-Path $repo $artName), "artifact-$artName`n", $utf8)
        $null = Invoke-SizeGit -Dir $repo -Args @('add', $artName) -EmptyCfg $emptyCfg
        $null = Invoke-SizeGit -Dir $repo -Args @('commit', '-m', "add $artName") -EmptyCfg $emptyCfg
        $artSha = Invoke-SizeGit -Dir $repo -Args @('rev-parse', 'HEAD') -EmptyCfg $emptyCfg
        $artErr = ''
        try { $null = & $verifyScript -RepositoryRoot $repo -PushRange "$artHeadBefore..$artSha" } catch { $artErr = $_.Exception.Message }
        Assert-That ($artErr -ceq "PUSH_ARTIFACT_FORBIDDEN:$artName") "verify-push-size blocks forbidden artifact $artName"
    }

    # 6. Single-SHA PushRange honors BaseRef scoping instead of scanning full history
    $singleOut = & $verifyScript -RepositoryRoot $repo -BaseRef $baseSha -PushRange $cleanSha -Json | ConvertFrom-Json
    Assert-That ($singleOut.status -ceq 'pass' -and $singleOut.blobCount -eq 1 -and $singleOut.range -ceq "$baseSha..$cleanSha") 'verify-push-size scopes single-SHA PushRange to BaseRef'

    # 7. Bulk OIDs (> pipe buffer) drain async without deadlock
    $bulkRepo = Join-Path $fixtureRoot 'bulk-repo'
    [void][IO.Directory]::CreateDirectory($bulkRepo)
    $null = Invoke-SizeGit -Dir $bulkRepo -Args @('init', '--initial-branch=main') -EmptyCfg $emptyCfg
    $null = Invoke-SizeGit -Dir $bulkRepo -Args @('config', 'user.name', 'g0ldenc0de2027') -EmptyCfg $emptyCfg
    $null = Invoke-SizeGit -Dir $bulkRepo -Args @('config', 'user.email', ('351911852+g0ldenc0de2027@' + 'users.noreply.github.com')) -EmptyCfg $emptyCfg
    for ($n = 0; $n -lt 400; $n++) {
        $fname = ('f{0:D3}.txt' -f $n)
        [IO.File]::WriteAllText((Join-Path $bulkRepo $fname), "item-$n`n", $utf8)
    }
    $null = Invoke-SizeGit -Dir $bulkRepo -Args @('add', '.') -EmptyCfg $emptyCfg
    $null = Invoke-SizeGit -Dir $bulkRepo -Args @('commit', '-m', 'bulk 400 files') -EmptyCfg $emptyCfg
    $bulkSha = Invoke-SizeGit -Dir $bulkRepo -Args @('rev-parse', 'HEAD') -EmptyCfg $emptyCfg
    $bulkOut = & $verifyScript -RepositoryRoot $bulkRepo -PushRange $bulkSha -Json | ConvertFrom-Json
    Assert-That ($bulkOut.status -ceq 'pass' -and $bulkOut.blobCount -eq 400) 'verify-push-size handles 400+ OIDs without stdin/stdout pipe deadlock'

    # 8. git diff --name-only catches forbidden extension even on identical renamed blob OID
    $renBase = Invoke-SizeGit -Dir $bulkRepo -Args @('rev-parse', 'HEAD') -EmptyCfg $emptyCfg
    $null = Invoke-SizeGit -Dir $bulkRepo -Args @('mv', 'f000.txt', 'sneaky.sqlite') -EmptyCfg $emptyCfg
    $null = Invoke-SizeGit -Dir $bulkRepo -Args @('commit', '-m', 'rename blob to forbidden ext') -EmptyCfg $emptyCfg
    $renHead = Invoke-SizeGit -Dir $bulkRepo -Args @('rev-parse', 'HEAD') -EmptyCfg $emptyCfg
    $renErr = ''
    try { $null = & $verifyScript -RepositoryRoot $bulkRepo -PushRange "$renBase..$renHead" } catch { $renErr = $_.Exception.Message }
    Assert-That ($renErr -ceq 'PUSH_ARTIFACT_FORBIDDEN:sneaky.sqlite') 'verify-push-size catches forbidden extension on identical reused blob via git diff'

    # 9. Hosted workflow enforces verify-push-size.ps1 on pull requests and quality-gate.ps1 runs embedded viewer JS check
    $wfText = [IO.File]::ReadAllText((Join-Path $repoRoot '.github/workflows/quality-gate.yml'), $utf8)
    $qgText = [IO.File]::ReadAllText((Join-Path $repoRoot 'scripts/quality-gate.ps1'), $utf8)
    Assert-That ($wfText.Contains('verify-push-size.ps1') -and $qgText.Contains('gate-viewer-script-') -and $qgText.Contains('--check')) 'quality-gate.yml runs verify-push-size.ps1 and quality-gate.ps1 runs embedded viewer JS check'
} finally {
    Remove-GitFixtureTempDirectory $fixtureRoot
}
