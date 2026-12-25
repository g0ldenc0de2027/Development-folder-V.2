#Requires -Version 7.6
param([switch]$ObserveFirstGoTest)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

. (Join-Path $PSScriptRoot 'git-fixture-temp.ps1')
$repoRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
Import-Module (Join-Path $repoRoot 'scripts/lib/ProjectHandover.psm1') -Force
Import-Module (Join-Path $repoRoot 'scripts/lib/StudioSigning.psm1') -Force

function Assert-That([bool]$Condition, [string]$Name) {
    if (-not $Condition) { throw "FAIL: $Name" }
    Write-Host "PASS: $Name"
}

function Invoke-TestCleanGit {
    param(
        [Parameter(Mandatory)][string]$Dir,
        [Parameter(Mandatory)][string[]]$Args
    )
    $gitExe = (Get-Command git -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
    $enc = [Text.UTF8Encoding]::new($false, $true)
    $psi = [Diagnostics.ProcessStartInfo]::new($gitExe)
    $psi.UseShellExecute = $false
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.StandardOutputEncoding = $enc
    $psi.StandardErrorEncoding = $enc
    foreach ($k in @($psi.Environment.Keys)) {
        if ($k.StartsWith('GIT_', [StringComparison]::OrdinalIgnoreCase)) { $null = $psi.Environment.Remove($k) }
    }
    $psi.Environment['GIT_CONFIG_NOSYSTEM'] = '1'
    $psi.Environment['GIT_CONFIG_GLOBAL'] = $emptyCfg
    $psi.Environment['GCM_INTERACTIVE'] = 'never'
    $psi.Environment['LC_ALL'] = 'C'
    $psi.ArgumentList.Add('-C')
    $psi.ArgumentList.Add($Dir)
    foreach ($a in $Args) { $psi.ArgumentList.Add($a) }
    $proc = [Diagnostics.Process]::Start($psi)
    try {
        $outTask = $proc.StandardOutput.ReadToEndAsync()
        $errTask = $proc.StandardError.ReadToEndAsync()
        if (-not $proc.WaitForExit(30000)) { try { $proc.Kill($true) } catch { [void]$_.Exception.Message }; throw 'E2E_GIT_TIMEOUT' }
        $out = $outTask.GetAwaiter().GetResult()
        $err = $errTask.GetAwaiter().GetResult()
        if ($proc.ExitCode -ne 0) { throw "E2E_GIT_FAILED ($($Args -join ' ')): $err" }
        return $out.Trim()
    } finally {
        $proc.Dispose()
    }
}

function Invoke-DfCli {
    param([Parameter(Mandatory)][string[]]$Arguments)
    $pwshExe = (Get-Process -Id $PID).Path
    $dfScript = (Resolve-Path -LiteralPath (Join-Path $repoRoot 'scripts/df.ps1')).Path
    $enc = [Text.UTF8Encoding]::new($false)
    $psi = [Diagnostics.ProcessStartInfo]::new($pwshExe)
    $psi.UseShellExecute = $false
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.StandardOutputEncoding = $enc
    $psi.StandardErrorEncoding = $enc
    foreach ($k in @($psi.Environment.Keys)) {
        if ($k.StartsWith('GIT_', [StringComparison]::OrdinalIgnoreCase)) { $null = $psi.Environment.Remove($k) }
    }
    $psi.Environment['GIT_CONFIG_NOSYSTEM'] = '1'
    $psi.Environment['GIT_CONFIG_GLOBAL'] = $emptyCfg
    $psi.Environment['GCM_INTERACTIVE'] = 'never'
    foreach ($a in (@('-NoLogo', '-NoProfile', '-NonInteractive', '-File', $dfScript) + $Arguments)) {
        $psi.ArgumentList.Add($a)
    }
    $proc = [Diagnostics.Process]::Start($psi)
    try {
        $outTask = $proc.StandardOutput.ReadToEndAsync()
        $errTask = $proc.StandardError.ReadToEndAsync()
        if (-not $proc.WaitForExit(120000)) { try { $proc.Kill($true) } catch { [void]$_.Exception.Message }; throw 'E2E_DF_TIMEOUT' }
        return [pscustomobject]@{
            ExitCode = $proc.ExitCode
            StdOut   = $outTask.GetAwaiter().GetResult()
            StdErr   = $errTask.GetAwaiter().GetResult()
        }
    } finally {
        $proc.Dispose()
    }
}

function Invoke-NativeTool {
    param(
        [Parameter(Mandatory)][string]$Executable,
        [Parameter(Mandatory)][string[]]$Arguments,
        [Parameter(Mandatory)][string]$WorkingDirectory,
        [hashtable]$ExtraEnv = @{},
        [int]$TimeoutMs = 240000
    )
    $enc = [Text.UTF8Encoding]::new($false, $true)
    $psi = [Diagnostics.ProcessStartInfo]::new($Executable)
    $psi.UseShellExecute = $false
    $psi.WorkingDirectory = $WorkingDirectory
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.StandardOutputEncoding = $enc
    $psi.StandardErrorEncoding = $enc
    foreach ($k in @($psi.Environment.Keys)) {
        if ($k.StartsWith('GIT_', [StringComparison]::OrdinalIgnoreCase)) { $null = $psi.Environment.Remove($k) }
    }
    foreach ($kv in $ExtraEnv.GetEnumerator()) {
        $psi.Environment[[string]$kv.Key] = [string]$kv.Value
    }
    foreach ($a in $Arguments) { $psi.ArgumentList.Add($a) }
    $proc = [Diagnostics.Process]::Start($psi)
    try {
        $outTask = $proc.StandardOutput.ReadToEndAsync()
        $errTask = $proc.StandardError.ReadToEndAsync()
        if (-not $proc.WaitForExit($TimeoutMs)) { try { $proc.Kill($true) } catch { [void]$_.Exception.Message }; throw 'E2E_TOOL_TIMEOUT' }
        return [pscustomobject]@{
            ExitCode = $proc.ExitCode
            StdOut   = $outTask.GetAwaiter().GetResult()
            StdErr   = $errTask.GetAwaiter().GetResult()
        }
    } finally {
        $proc.Dispose()
    }
}

$utf8 = [Text.UTF8Encoding]::new($false, $true)
$emptyCfg = (Resolve-Path -LiteralPath (Join-Path $repoRoot 'config/git-empty.config')).Path
$goCmd = Get-Command go -CommandType Application -ErrorAction Stop | Select-Object -First 1
$nodeCmd = Get-Command node -CommandType Application -ErrorAction Stop | Select-Object -First 1

$fixtureRoot = Join-Path ([IO.Path]::GetTempPath()) ('df-e2e-' + [guid]::NewGuid().ToString('N').Substring(0, 12))
New-GitFixtureTempDirectory $fixtureRoot
try {
    $projectsDir = Join-Path $fixtureRoot 'projects'
    [void][IO.Directory]::CreateDirectory($projectsDir)

    # 1. Scaffold fresh Lite/C1 project via CLI (go-service + ts-web)
    $newRes = Invoke-DfCli -Arguments @('new', '-Name', 'lite-e2e-app', '-Destination', $projectsDir, '-Profiles', 'go-service,ts-web', '-Tier', 'C1', '-RiskProfile', 'Lite', '-NdaLevel', 'public', '-Json')
    $newObj = $newRes.StdOut | ConvertFrom-Json
    $appDir = [string]$newObj.targetDir
    $cleanSt = Invoke-TestCleanGit -Dir $appDir -Args @('status', '--porcelain')
    Assert-That (
        $newRes.ExitCode -eq 0 -and
        $newObj.riskProfile -ceq 'Lite' -and
        $newObj.tier -ceq 'C1' -and
        [string]::IsNullOrWhiteSpace($cleanSt) -and
        -not (Test-Path -LiteralPath (Join-Path $appDir 'runbooks/deploy.md')) -and
        -not (Test-Path -LiteralPath (Join-Path $appDir 'design/ux-states.md'))
    ) 'DF-30/DF-32: df new scaffolds clean Lite/C1 repository without Full-only overhead'

    # 2. Structural SDD gates on Lite scaffold + fail-closed SpecConverge before evidence
    $specLint = Invoke-DfCli -Arguments @('gate', '-Spec', '-ProjectRoot', $appDir, '-RiskProfile', 'Lite', '-Json')
    $intakeGate = Invoke-DfCli -Arguments @('gate', '-Intake', '-ProjectRoot', $appDir, '-RiskProfile', 'Lite', '-Json')
    $contractGate = Invoke-DfCli -Arguments @('gate', '-Contract', '-ProjectRoot', $appDir, '-Strict', '-Json')
    $convFail = Invoke-DfCli -Arguments @('gate', '-SpecConverge', '-ProjectRoot', $appDir, '-Json')
    $intakeObj = $intakeGate.StdOut | ConvertFrom-Json
    $contractObj = $contractGate.StdOut | ConvertFrom-Json
    $convFailObj = $convFail.StdOut | ConvertFrom-Json
    Assert-That (
        $specLint.ExitCode -eq 0 -and ($specLint.StdOut | ConvertFrom-Json).status -ceq 'pass' -and
        $intakeGate.ExitCode -eq 0 -and $intakeObj.status -ceq 'pass' -and $intakeObj.s2AutoBreaker.action -ceq 'AUTO_PROCEED' -and
        $contractGate.ExitCode -eq 0 -and $contractObj.status -ceq 'pass' -and $contractObj.hasRfc9457 -and
        $convFail.ExitCode -ne 0 -and $convFailObj.status -ceq 'fail' -and $convFailObj.implemented -eq 0 -and $convFailObj.items[0].evidenceIssue -ceq 'EVIDENCE_PENDING'
    ) 'DF-32: Lite scaffold passes Spec/Intake (AUTO_PROCEED)/Contract gates and fails closed on SpecConverge before evidence'

    # 3. Acceptance scaffold -> RED run -> Green implementation -> Oracle + SpecConverge PASS
    [void][IO.Directory]::CreateDirectory((Join-Path $appDir 'spec/acceptance'))
    [IO.File]::WriteAllText((Join-Path $appDir 'spec/acceptance/fr-001.feature'), "@FR-001 @NFR-001`nFeature: Health`n  Scenario: Health endpoint returns ok`n    Given server is initialized`n    When GET /health is requested`n    Then status is 200 and body status is ok`n  @negative`n  Scenario: Unknown path rejected`n    Given server is initialized`n    When GET /unknown is requested`n    Then status is 404`n", $utf8)
    $scRes = Invoke-DfCli -Arguments @('spec', 'scaffold-tests', '-ProjectRoot', $appDir, '-Stack', 'go-service', '-Json')
    $scObj = $scRes.StdOut | ConvertFrom-Json
    $oraclePre = Invoke-DfCli -Arguments @('gate', '-Oracle', '-ProjectRoot', $appDir, '-Strict', '-Json')
    $oraclePreObj = $oraclePre.StdOut | ConvertFrom-Json
    Assert-That (
        $scRes.ExitCode -eq 0 -and $scObj.status -ceq 'created' -and $scObj.files[0].written -and
        $oraclePre.ExitCode -eq 0 -and $oraclePreObj.status -ceq 'pass' -and $oraclePreObj.scannedFiles -eq 3
    ) 'DF-32: df spec scaffold-tests creates Go acceptance skeleton passing strict Test-Oracle'

    # Approximate time until return before the RED check, or until an exception reaches finally; not just the native wait.
    if ($ObserveFirstGoTest) {
        $firstGoOutcome = 'call_exception'
        try { $firstGoTimer = [Diagnostics.Stopwatch]::StartNew() } catch { $firstGoTimer = $null }
    }
    try {
    $redGo = Invoke-NativeTool -Executable $goCmd.Source -Arguments @('test', './...') -WorkingDirectory $appDir -ExtraEnv @{ GOWORK = 'off' }
        if ($ObserveFirstGoTest) {
            $firstGoOutcome = 'returned_red_unconfirmed'
            try { if ($null -ne $firstGoTimer) { $firstGoTimer.Stop() } } catch { $firstGoTimer = $null }
        }
    Assert-That ($redGo.ExitCode -ne 0 -and $redGo.StdOut.Contains('TODO(FR-001,NFR-001)')) 'DF-32: generated TDD acceptance skeleton fails red before implementation'
        if ($ObserveFirstGoTest) { $firstGoOutcome = 'returned_red_confirmed' }
    } finally {
        if ($ObserveFirstGoTest -and $null -ne $firstGoTimer) {
            try {
                Write-Host ('E2E_FIRST_GO outcome={0} observed_ms={1}' -f $firstGoOutcome, $firstGoTimer.ElapsedMilliseconds) -ErrorAction Stop
            } catch {
                [void]$_.Exception.Message
            }
        }
    }

    $greenGoRoutes = @'
package main

import (
	"io"
	"net/http"
	"net/http/httptest"
	"sort"
	"strings"
	"testing"
	"time"
)

func TestE2ERoutesNegativeAndLatency(t *testing.T) {
	srv := httptest.NewServer(routes())
	defer srv.Close()
	client := srv.Client()

	respOk, err := client.Get(srv.URL + "/health")
	if err != nil {
		t.Fatalf("GET /health request failed: %v", err)
	}
	bodyOk, err := io.ReadAll(respOk.Body)
	respOk.Body.Close()
	if err != nil {
		t.Fatalf("read /health body: %v", err)
	}
	if respOk.StatusCode != http.StatusOK || !strings.Contains(string(bodyOk), `"ok"`) {
		t.Fatalf("expected 200 ok from /health, got %d %q", respOk.StatusCode, string(bodyOk))
	}

	respMissing, err := client.Get(srv.URL + "/unknown")
	if err != nil {
		t.Fatalf("GET /unknown request failed: %v", err)
	}
	respMissing.Body.Close()
	if respMissing.StatusCode != http.StatusNotFound {
		t.Fatalf("expected 404 from /unknown, got %d", respMissing.StatusCode)
	}

	samples := make([]time.Duration, 0, 20)
	for i := 0; i < 20; i++ {
		start := time.Now()
		r, err := client.Get(srv.URL + "/health")
		if err != nil {
			t.Fatalf("iteration %d GET /health failed: %v", i, err)
		}
		_, _ = io.Copy(io.Discard, r.Body)
		r.Body.Close()
		if r.StatusCode != http.StatusOK {
			t.Fatalf("iteration %d expected 200, got %d", i, r.StatusCode)
		}
		samples = append(samples, time.Since(start))
	}
	sort.Slice(samples, func(i, j int) bool { return samples[i] < samples[j] })
	p95 := samples[18]
	if p95 > 200*time.Millisecond {
		t.Fatalf("expected loopback HTTP /health p95 <= 200ms, got %v", p95)
	}
}
'@
    [IO.File]::WriteAllText((Join-Path $appDir 'cmd/server/e2e_routes_test.go'), ($greenGoRoutes -replace "`r`n", "`n") + "`n", $utf8)

    $greenGoAcc = @'
package acceptance_test

import (
	"os/exec"
	"strings"
	"testing"
)

func TestFr001Scenario1(t *testing.T) {
	cmd := exec.Command("go", "test", "-v", "../../cmd/server", "-run", "TestHealth")
	out, err := cmd.CombinedOutput()
	if err != nil || !strings.Contains(string(out), "PASS") {
		t.Fatalf("starter health scenario failed: %v\n%s", err, string(out))
	}
}

func TestFr001Scenario2(t *testing.T) {
	cmd := exec.Command("go", "test", "-v", "../../cmd/server", "-run", "TestE2ERoutesNegativeAndLatency")
	out, err := cmd.CombinedOutput()
	if err != nil || !strings.Contains(string(out), "PASS") {
		t.Fatalf("negative /unknown and latency scenario failed: %v\n%s", err, string(out))
	}
}
'@
    [IO.File]::WriteAllText((Join-Path $appDir 'tests/acceptance/fr_001_acceptance_test.go'), ($greenGoAcc -replace "`r`n", "`n") + "`n", $utf8)
    $oracleFinal = Invoke-DfCli -Arguments @('gate', '-Oracle', '-ProjectRoot', $appDir, '-Strict', '-Json')
    $oracleFinalObj = $oracleFinal.StdOut | ConvertFrom-Json
    $greenGo = Invoke-NativeTool -Executable $goCmd.Source -Arguments @('test', './...') -WorkingDirectory $appDir -ExtraEnv @{ GOWORK = 'off' }
    $tsExec = Invoke-NativeTool -Executable $nodeCmd.Source -Arguments @('--input-type=module', '-e', "import { health } from './src/index.ts'; if (health() !== 'ok') process.exit(1);") -WorkingDirectory $appDir
    Assert-That ($oracleFinal.ExitCode -eq 0 -and $oracleFinalObj.status -ceq 'pass' -and $oracleFinalObj.scannedFiles -eq 4 -and $greenGo.ExitCode -eq 0 -and $tsExec.ExitCode -eq 0) 'DF-32: final HTTP /health + /unknown + p95 tests pass strict Test-Oracle, Go, and TypeScript execution'

    $null = Invoke-TestCleanGit -Dir $appDir -Args @('add', 'spec/acceptance/fr-001.feature', 'cmd/server/e2e_routes_test.go', 'tests/acceptance/fr_001_acceptance_test.go')
    $null = Invoke-TestCleanGit -Dir $appDir -Args @('commit', '-m', 'test(acceptance): add verified FR-001/NFR-001 checks')
    $evSha = Invoke-TestCleanGit -Dir $appDir -Args @('rev-parse', 'HEAD')

    [IO.File]::WriteAllText((Join-Path $appDir 'plan/traceability.csv'), "req_id,adr_id,task_id,ac_id,test_id,ev_id,ev_sha,ev_status,status`nFR-001,ADR-0001,T-001,AC-001,cmd/server/main_test.go,EV-001,$evSha,PASS,done`nNFR-001,ADR-0001,T-001,AC-002,tests/acceptance/fr_001_acceptance_test.go,EV-002,$evSha,PASS,done`n", $utf8)
    $null = Invoke-TestCleanGit -Dir $appDir -Args @('add', 'plan/traceability.csv')
    $null = Invoke-TestCleanGit -Dir $appDir -Args @('commit', '-m', 'chore(traceability): bind FR-001 and NFR-001 evidence')

    $convPass = Invoke-DfCli -Arguments @('gate', '-SpecConverge', '-ProjectRoot', $appDir, '-Strict', '-Json')
    $convPassObj = $convPass.StdOut | ConvertFrom-Json
    Assert-That ($convPass.ExitCode -eq 0 -and $convPassObj.status -ceq 'pass' -and $convPassObj.implemented -eq 2 -and $convPassObj.stale -eq 0) 'DF-32: SpecConverge strict passes cleanly with real test files and committed SHA evidence'

    # 4. Dirty tree isolation -> Signed CodeTransfer Handover -> Unzip Clean-Room Execution
    $deliverySha = Invoke-TestCleanGit -Dir $appDir -Args @('rev-parse', 'HEAD')
    $committedReadme = [IO.File]::ReadAllText((Join-Path $appDir 'README.md'), $utf8)
    [IO.File]::WriteAllText((Join-Path $appDir 'dirty-local.txt'), "untracked leak attempt`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $appDir 'README.md'), "# DIRTY UNCOMMITTED MUTATION`n", $utf8)

    $keysDir = Join-Path $fixtureRoot 'signing-keys'
    $kp = New-DfSigningKeyPair -OutDir $keysDir -KeyId 'lite-e2e-signing'
    $codeOutDir = Join-Path $fixtureRoot 'handover-codetransfer'
    $codeRes = Export-DfHandoverPack -ProjectRoot $appDir -OutDir $codeOutDir -CommitSha $deliverySha -DeliveryMode 'CodeTransfer' -SigningKeyPath $kp.privateKeyPath -Signer 'e2e-release' -IncludeUat -IncludeRetiredChecklist -CleanRoomVerify
    $codeZip = Join-Path $codeOutDir $codeRes.archiveFile

    $crVerify = Test-DfCleanRoomHandover -ArchivePath $codeZip -DeliveryMode 'CodeTransfer' -PublicKeyPath $kp.publicKeyPath -ExpectedKeyFingerprint $kp.keyFingerprintSha256 -RequirePinnedKey -RequireSbom -RequireUat
    $cliVerify = Invoke-DfCli -Arguments @('handover', '-VerifyArchive', $codeZip, '-PublicKeyPath', $kp.publicKeyPath, '-DeliveryMode', 'CodeTransfer', '-RequireSbom', '-RequireUat', '-Json')
    Assert-That (
        $codeRes.status -ceq 'exported' -and
        $crVerify.status -ceq 'pass' -and
        $crVerify.archiveIntact -and
        $crVerify.signatureVerified -and
        $crVerify.signatureTrust -ceq 'PINNED_TRUSTED' -and
        -not $crVerify.deployed -and
        -not $crVerify.uatPassed -and
        $cliVerify.ExitCode -eq 0 -and
        ($cliVerify.StdOut | ConvertFrom-Json).status -ceq 'pass'
    ) 'DF-32: Signed CodeTransfer handover passes pinned ECDSA Clean-Room verification and keeps deployed/uatPassed false'

    $extractedCodeDir = Join-Path $fixtureRoot 'cleanroom-unzipped-code'
    [IO.Compression.ZipFile]::ExtractToDirectory($codeZip, $extractedCodeDir, $utf8)
    $deliveredReadme = [IO.File]::ReadAllText((Join-Path $extractedCodeDir 'README.md'), $utf8)
    $goDelivered = Invoke-NativeTool -Executable $goCmd.Source -Arguments @('test', './...') -WorkingDirectory $extractedCodeDir -ExtraEnv @{ GOWORK = 'off' }
    $tsDelivered = Invoke-NativeTool -Executable $nodeCmd.Source -Arguments @('--input-type=module', '-e', "import { health } from './src/index.ts'; if (health() !== 'ok') process.exit(1);") -WorkingDirectory $extractedCodeDir
    Assert-That (
        -not (Test-Path -LiteralPath (Join-Path $extractedCodeDir 'dirty-local.txt')) -and
        $deliveredReadme -ceq $committedReadme -and
        (Test-Path -LiteralPath (Join-Path $extractedCodeDir 'UAT-SCRIPT.md') -PathType Leaf) -and
        $goDelivered.ExitCode -eq 0 -and
        $tsDelivered.ExitCode -eq 0
    ) 'DF-32: Extracted Clean-Room ZIP excludes dirty edits and executes delivered Go + TypeScript starter cleanly'

    # 5. SaaS bundle excludes source code & tamper check fails closed
    $saasOutDir = Join-Path $fixtureRoot 'handover-saas'
    $saasRes = Export-DfHandoverPack -ProjectRoot $appDir -OutDir $saasOutDir -CommitSha $deliverySha -DeliveryMode 'SaaS' -SigningKeyPath $kp.privateKeyPath -IncludeUat -CleanRoomVerify
    $saasZip = Join-Path $saasOutDir $saasRes.archiveFile
    $crSaasOk = Invoke-DfCli -Arguments @('handover', '-VerifyArchive', $saasZip, '-PublicKeyPath', $kp.publicKeyPath, '-DeliveryMode', 'SaaS', '-RequireSbom', '-RequireUat', '-Json')
    $crSaasLeak = Invoke-DfCli -Arguments @('handover', '-VerifyArchive', $codeZip, '-DeliveryMode', 'SaaS', '-Json')

    $tamperedZip = Join-Path $fixtureRoot 'tampered-handover.zip'
    [IO.File]::Copy($codeZip, $tamperedZip, $true)
    $tamperArchive = [IO.Compression.ZipFile]::Open($tamperedZip, [IO.Compression.ZipArchiveMode]::Update)
    try {
        $readmeEntry = $tamperArchive.GetEntry('README.md')
        if ($null -eq $readmeEntry) { throw 'EXPECTED_README_ZIP_ENTRY_MISSING' }
        $readmeEntry.Delete()
        $badEntry = $tamperArchive.CreateEntry('README.md')
        $sw = [IO.StreamWriter]::new($badEntry.Open(), $utf8)
        try { $sw.Write("# TAMPERED PAYLOAD`n") } finally { $sw.Dispose() }
    } finally {
        $tamperArchive.Dispose()
    }
    $tamperVerify = Invoke-DfCli -Arguments @('handover', '-VerifyArchive', $tamperedZip, '-Json')
    $tamperObj = $tamperVerify.StdOut | ConvertFrom-Json

    Assert-That (
        $crSaasOk.ExitCode -eq 0 -and
        -not ($saasRes.files.path -ccontains 'cmd/server/main.go') -and
        -not ($saasRes.files.path -ccontains 'src/index.ts') -and
        $crSaasLeak.ExitCode -ne 0 -and ($crSaasLeak.StdOut | ConvertFrom-Json).findings.code -ccontains 'CLEANROOM_SAAS_SOURCE_LEAK' -and
        $tamperVerify.ExitCode -ne 0 -and -not $tamperObj.archiveIntact -and ($tamperObj.findings.code -ccontains 'CLEANROOM_SHA_MISMATCH')
    ) 'DF-32: SaaS mode excludes code cleanly while rejecting CodeTransfer leak and tampered payload CLEANROOM_SHA_MISMATCH fail-closed'

    # 6. T-260 V319-FACTORY-01 E2E: ts-web scaffold + pnpm-lock.yaml produces resolved-lock SBOM
    $e2ePnpmParent = Join-Path $fixtureRoot 'e2e-pnpm'
    [void][IO.Directory]::CreateDirectory($e2ePnpmParent)
    $e2eNewCli = Invoke-DfCli -Arguments @('new', '-Name', 'e2e-web-app', '-Destination', $e2ePnpmParent, '-Profiles', 'ts-web', '-Tier', 'C2', '-RiskProfile', 'Lite', '-Json')
    if ($e2eNewCli.ExitCode -ne 0) { throw "DF-32/T-260 df new ts-web failed: $($e2eNewCli.StdErr)" }
    $e2eWebDir = ($e2eNewCli.StdOut | ConvertFrom-Json).targetDir
    [IO.File]::WriteAllText((Join-Path $e2eWebDir 'pnpm-lock.yaml'), "lockfileVersion: '9.0'`npackages:`n  'typescript@5.7.3':`n    resolution: {integrity: sha512-ts}`n  'vitest@3.0.0':`n    resolution: {integrity: sha512-vt}`n", $utf8)
    $e2eSbomCli = Invoke-DfCli -Arguments @('deps', 'sbom', '-ProjectRoot', $e2eWebDir, '-Json')
    $e2eSbomObj = $e2eSbomCli.StdOut | ConvertFrom-Json
    Assert-That (
        $e2eSbomCli.ExitCode -eq 0 -and
        $e2eSbomObj.mode -ceq 'resolved-lock' -and
        $e2eSbomObj.complete -eq $true -and
        $e2eSbomObj.componentCount -ge 2
    ) 'DF-32/T-260: df deps sbom on ts-web with pnpm-lock.yaml achieves resolved-lock coverage'
} finally {
    Remove-GitFixtureTempDirectory $fixtureRoot
}
