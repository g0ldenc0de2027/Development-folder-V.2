#Requires -Version 7.6
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$script:passed = 0
$script:failures = [Collections.Generic.List[string]]::new()

function Assert-Check {
    param(
        [Parameter(Mandatory)][bool]$Condition,
        [Parameter(Mandatory)][string]$Name,
        [string]$Detail = ''
    )
    if ($Condition) {
        $script:passed++
        Write-Output "PASS: $Name"
    } else {
        $script:failures.Add("$Name :: $Detail")
        Write-Output "FAIL: $Name :: $Detail"
    }
}

function Invoke-NodeTestSuite {
    param(
        [Parameter(Mandatory)][string]$NodeExe,
        [Parameter(Mandatory)][string]$RepoRoot,
        [Parameter(Mandatory)][string]$TestFile
    )
    $psi = [Diagnostics.ProcessStartInfo]::new()
    $psi.FileName = $NodeExe
    $psi.WorkingDirectory = $RepoRoot
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.StandardOutputEncoding = [Text.UTF8Encoding]::new($false)
    $psi.StandardErrorEncoding = [Text.UTF8Encoding]::new($false)
    $psi.ArgumentList.Add('--test')
    $psi.ArgumentList.Add($TestFile)

    $proc = [Diagnostics.Process]::Start($psi)
    try {
        $outTask = $proc.StandardOutput.ReadToEndAsync()
        $errTask = $proc.StandardError.ReadToEndAsync()
        if (-not $proc.WaitForExit(120000)) {
            try { $proc.Kill($true) } catch { [void]$_.Exception.Message }
            throw 'NODE_TEST_TIMEOUT'
        }
        [Threading.Tasks.Task]::WaitAll(@($outTask, $errTask))
        return [pscustomobject]@{
            ExitCode = $proc.ExitCode
            StdOut   = $outTask.Result
            StdErr   = $errTask.Result
        }
    } finally {
        $proc.Dispose()
    }
}

$repoRoot = Split-Path -Parent $PSScriptRoot
$nodeExe = (Get-Command node -ErrorAction Stop | Select-Object -First 1).Source
$testFile = Join-Path $repoRoot 'control-center/test/audit-t490.test.mjs'
$modulePath = Join-Path $repoRoot 'scripts/lib/DesignEngine.psm1'
$tmpRoot = Join-Path ([IO.Path]::GetTempPath()) ('df-t490-' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
$linkPath = ''

try {
    $null = New-Item -ItemType Directory -Path $tmpRoot -Force

    # 1. Node >= 22 strict audit suite (all 10 audit IDs).
    $nodeRes = Invoke-NodeTestSuite -NodeExe $nodeExe -RepoRoot $repoRoot -TestFile $testFile
    $combined = $nodeRes.StdOut + "`n" + $nodeRes.StdErr
    Assert-Check ($nodeRes.ExitCode -eq 0) 'node --test audit-t490.test.mjs exits 0' ("exit=$($nodeRes.ExitCode); stderr=$($nodeRes.StdErr)")
    Assert-Check (-not ($combined -match '(?m)^(?:\s*✖|not ok\s)')) 'node --test reports zero failing tests' $combined
    Assert-Check ($combined -match '(?m)(?:#|ℹ)\s*fail\s+0\b') 'node --test summary has fail 0' $combined

    # 2. Invoke-DfDesignFix path containment & symlink guards.
    Import-Module -Name $modulePath -Force
    $proj = Join-Path $tmpRoot 'proj'
    $outside = Join-Path $tmpRoot 'outside'
    $null = New-Item -ItemType Directory -Path $proj -Force
    $null = New-Item -ItemType Directory -Path $outside -Force
    $outsideCss = Join-Path $outside 'outside.css'
    [IO.File]::WriteAllText($outsideCss, ".a { margin-left: 8px; }`n", [Text.UTF8Encoding]::new($false))
    $outsideParentCss = Join-Path $tmpRoot 'outside.css'
    [IO.File]::WriteAllText($outsideParentCss, ".b { margin-left: 8px; }`n", [Text.UTF8Encoding]::new($false))

    $traversalMessage = ''
    try {
        $null = Invoke-DfDesignFix -ControlPlaneRoot $repoRoot -ProjectRoot $proj -TargetPath '../outside.css' -DryRun
    } catch {
        $traversalMessage = $_.Exception.Message
    }
    Assert-Check ($traversalMessage -match 'DESIGN_FIX_PATH_TRAVERSAL') 'Invoke-DfDesignFix rejects ../outside.css with DESIGN_FIX_PATH_TRAVERSAL' $traversalMessage

    $absTraversalMessage = ''
    try {
        $null = Invoke-DfDesignFix -ControlPlaneRoot $repoRoot -ProjectRoot $proj -TargetPath $outsideCss -DryRun
    } catch {
        $absTraversalMessage = $_.Exception.Message
    }
    Assert-Check ($absTraversalMessage -match 'DESIGN_FIX_PATH_TRAVERSAL') 'Invoke-DfDesignFix rejects absolute outside target with DESIGN_FIX_PATH_TRAVERSAL' $absTraversalMessage

    $linkPath = Join-Path $proj 'escape-link'
    $linkCreated = $false
    try {
        $null = New-Item -ItemType Junction -Path $linkPath -Target $outside -ErrorAction Stop
        $linkCreated = $true
    } catch {
        try {
            $null = [IO.Directory]::CreateSymbolicLink($linkPath, $outside, [IO.DirectorySymbolicLinkOption]::CreateDirectoryJunction)
            $linkCreated = $true
        } catch {
            $inner = $_.Exception
            while ($null -ne $inner.InnerException) { $inner = $inner.InnerException }
            if ($inner.Message -match 'privilege|Access is denied|Отказано в доступе|привилеги') {
                Write-Output 'SKIP: directory junction/symlink creation denied by OS privilege'
            } else {
                throw
            }
        }
    }

    if ($linkCreated) {
        $symlinkMessage = ''
        try {
            $null = Invoke-DfDesignFix -ControlPlaneRoot $repoRoot -ProjectRoot $proj -TargetPath (Join-Path $linkPath 'outside.css') -DryRun
        } catch {
            $symlinkMessage = $_.Exception.Message
        }
        Assert-Check ($symlinkMessage -match 'DESIGN_FIX_SYMLINK_REJECTED') 'Invoke-DfDesignFix rejects target under directory junction with DESIGN_FIX_SYMLINK_REJECTED' $symlinkMessage

        $dirSymlinkMessage = ''
        try {
            $null = Invoke-DfDesignFix -ControlPlaneRoot $repoRoot -ProjectRoot $proj -TargetPath $linkPath -DryRun
        } catch {
            $dirSymlinkMessage = $_.Exception.Message
        }
        Assert-Check ($dirSymlinkMessage -match 'DESIGN_FIX_SYMLINK_REJECTED') 'Invoke-DfDesignFix rejects directory junction itself with DESIGN_FIX_SYMLINK_REJECTED' $dirSymlinkMessage
    }
} finally {
    if ($linkPath -and (Test-Path -LiteralPath $linkPath)) {
        try { [IO.Directory]::Delete($linkPath, $false) } catch { Write-Warning ("Junction cleanup failed: " + $_.Exception.Message) }
    }
    if (Test-Path -LiteralPath $tmpRoot) {
        Remove-Item -LiteralPath $tmpRoot -Recurse -Force
    }
}

Write-Output ("SUMMARY: passed=" + $script:passed + " failed=" + $script:failures.Count)
if ($script:failures.Count -gt 0) {
    foreach ($failure in $script:failures) {
        Write-Output ("DETAIL: " + $failure)
    }
    exit 1
}
