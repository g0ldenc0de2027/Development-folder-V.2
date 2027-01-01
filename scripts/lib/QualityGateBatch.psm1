#Requires -Version 7.6
Set-StrictMode -Version Latest

function Invoke-VerifyGateBatch {
    <#
    .SYNOPSIS
    Executes independent verify/self-test gates concurrently with bounded workers,
    UTF-8 capture, per-gate timeouts, and fail-closed exit-code enforcement.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][object[]]$Gates,
        [ValidateRange(1, 16)][int]$Concurrency = 4,
        [ValidateRange(15, 600)][int]$TimeoutSeconds = 180
    )

    if ($Gates.Count -eq 0) { return }
    $utf8NoBom = [Text.UTF8Encoding]::new($false)
    $sw = [Diagnostics.Stopwatch]::StartNew()
    $queue = [Collections.Queue]::new($Gates)
    $active = [Collections.Generic.List[object]]::new()
    $results = [Collections.Generic.List[object]]::new()
    $failures = [Collections.Generic.List[string]]::new()

    try {
        while ($queue.Count -gt 0 -or $active.Count -gt 0) {
            while ($active.Count -lt $Concurrency -and $queue.Count -gt 0) {
                $g = $queue.Dequeue()
                $psi = [Diagnostics.ProcessStartInfo]::new([string]$g.Executable)
                $psi.UseShellExecute = $false
                $psi.CreateNoWindow = $true
                $psi.RedirectStandardOutput = $true
                $psi.RedirectStandardError = $true
                $psi.StandardOutputEncoding = $utf8NoBom
                $psi.StandardErrorEncoding = $utf8NoBom
                if ($g.PSObject.Properties['WorkingDirectory'] -and -not [string]::IsNullOrWhiteSpace([string]$g.WorkingDirectory)) {
                    $psi.WorkingDirectory = [string]$g.WorkingDirectory
                }
                foreach ($a in @($g.Arguments)) {
                    [void]$psi.ArgumentList.Add([string]$a)
                }
                $proc = [Diagnostics.Process]::Start($psi)
                $active.Add([pscustomobject]@{
                    Gate      = $g
                    Process   = $proc
                    OutTask   = $proc.StandardOutput.ReadToEndAsync()
                    ErrTask   = $proc.StandardError.ReadToEndAsync()
                    Stopwatch = [Diagnostics.Stopwatch]::StartNew()
                })
            }

            Start-Sleep -Milliseconds 50
            for ($i = $active.Count - 1; $i -ge 0; $i--) {
                $slot = $active[$i]
                $timedOut = $slot.Stopwatch.Elapsed.TotalSeconds -gt $TimeoutSeconds
                if ($slot.Process.HasExited -or $timedOut) {
                    if ($timedOut -and -not $slot.Process.HasExited) {
                        try { $slot.Process.Kill($true) } catch {}
                        $exitCode = -1
                    } else {
                        $slot.Process.WaitForExit()
                        $exitCode = $slot.Process.ExitCode
                    }
                    $null = [Threading.Tasks.Task]::WaitAll(@([Threading.Tasks.Task]$slot.OutTask, [Threading.Tasks.Task]$slot.ErrTask), 5000)
                    $stdout = if ($slot.OutTask.IsCompletedSuccessfully) { $slot.OutTask.Result } else { '' }
                    $stderr = if ($slot.ErrTask.IsCompletedSuccessfully) { $slot.ErrTask.Result } else { '' }
                    $slot.Process.Dispose()
                    $active.RemoveAt($i)

                    $results.Add([pscustomobject]@{
                        Name     = [string]$slot.Gate.Name
                        ExitCode = $exitCode
                        TimedOut = $timedOut
                        Seconds  = [Math]::Round($slot.Stopwatch.Elapsed.TotalSeconds, 2)
                        StdOut   = $stdout
                        StdErr   = $stderr
                    })
                    if ($timedOut -or $exitCode -ne 0) {
                        $failLabel = if ($timedOut) { "$($slot.Gate.Name) (timeout)" } else { "$($slot.Gate.Name) (exit=$exitCode)" }
                        $failures.Add($failLabel)
                    }
                }
            }
        }
    } finally {
        foreach ($slot in $active) {
            try { if (-not $slot.Process.HasExited) { $slot.Process.Kill($true) } } catch {}
            try { $slot.Process.Dispose() } catch {}
        }
    }

    foreach ($r in ($results | Sort-Object Name)) {
        if ($r.ExitCode -ne 0 -or $r.TimedOut) {
            Write-Output ("=== VERIFY-GATE FAIL {0} ({1:N2}s, exit={2}) ===" -f $r.Name, $r.Seconds, $r.ExitCode)
            if (-not [string]::IsNullOrWhiteSpace($r.StdOut)) { Write-Output $r.StdOut.TrimEnd("`r", "`n") }
            if (-not [string]::IsNullOrWhiteSpace($r.StdErr)) { Write-Output $r.StdErr.TrimEnd("`r", "`n") }
        } else {
            $firstLine = if (-not [string]::IsNullOrWhiteSpace($r.StdOut)) { ($r.StdOut.Trim() -split "`r?`n")[0] } else { 'OK' }
            Write-Output ("  [PASS] {0} ({1:N2}s): {2}" -f $r.Name, $r.Seconds, $firstLine)
        }
    }

    if ($failures.Count -gt 0) {
        throw ("Verify gate batch failed: " + ($failures -join ', '))
    }
    Write-Output ("PASS: verify gate batch passed ({0} gates; workers={1}; wall={2:N1}s)" -f $Gates.Count, $Concurrency, $sw.Elapsed.TotalSeconds)
}

function Assert-AllPsTestsCovered {
    <#
    .SYNOPSIS
    Zero-exclusion auto-discovery over all tests/*.ps1 files:
    - *-regressions.ps1, desktop-*.ps1, orch-*.ps1 must be registered in $ParallelSuites.
    - *-checks.ps1 must be registered or AST-invoked by a registered suite.
    - Remaining smoke/helper/fixture scripts (incl. opt-in Docker smoke tests) must either be
      invoked by a registered suite/quality-gate-regressions or parse cleanly with zero AST errors.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$RepoRoot,
        [Parameter(Mandatory)][object[]]$ParallelSuites
    )

    $testsDir = Join-Path $RepoRoot 'tests'
    $allPsFiles = @(Get-ChildItem -LiteralPath $testsDir -Filter '*.ps1' -File | Sort-Object Name)
    $registeredNames = @($ParallelSuites | ForEach-Object Name)

    $discoveredSuites = @($allPsFiles | Where-Object {
        $_.Name -cne 'quality-gate-regressions.ps1' -and
        ($_.Name -like '*-regressions.ps1' -or $_.Name -like 'desktop-*.ps1' -or $_.Name -like 'orch-*.ps1')
    } | Select-Object -ExpandProperty Name)
    $unregisteredSuites = @($discoveredSuites | Where-Object { $_ -cnotin $registeredNames })
    if ($unregisteredSuites.Count -gt 0) {
        throw ('QUALITY-GATE: unregistered regression suite(s): ' + ($unregisteredSuites -join ', '))
    }

    $discoveredChecks = @($allPsFiles | Where-Object { $_.Name -like '*-checks.ps1' } | Select-Object -ExpandProperty Name)
    if ($discoveredChecks.Count -gt 0) {
        $invokedCheckNames = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
        foreach ($suite in $ParallelSuites) {
            $parseTokens = $null; $parseErrs = $null
            $ast = [Management.Automation.Language.Parser]::ParseFile($suite.Path, [ref]$parseTokens, [ref]$parseErrs)
            if ($parseErrs -and $parseErrs.Count -gt 0) {
                throw "QUALITY-GATE: parse error in suite $($suite.Name): $($parseErrs[0].Message)"
            }
            $varToCheck = @{}
            foreach ($assign in $ast.FindAll({ param($n) $n -is [Management.Automation.Language.AssignmentStatementAst] }, $true)) {
                if ($assign.Left -is [Management.Automation.Language.VariableExpressionAst]) {
                    $rhsText = $assign.Right.Extent.Text
                    foreach ($c in $discoveredChecks) {
                        if ($rhsText.IndexOf($c, [StringComparison]::OrdinalIgnoreCase) -ge 0) {
                            $varToCheck[$assign.Left.VariablePath.UserPath] = $c
                        }
                    }
                }
            }
            foreach ($cmd in $ast.FindAll({ param($n) $n -is [Management.Automation.Language.CommandAst] }, $true)) {
                $cmdName = $cmd.GetCommandName()
                $isExecCall = (
                    $cmd.InvocationOperator -in @([Management.Automation.Language.TokenKind]::Ampersand, [Management.Automation.Language.TokenKind]::Dot) -or
                    ($null -ne $cmdName -and $cmdName -match '(?i)(?:^|[\\/])(?:pwsh|powershell)(?:\.exe)?$') -or
                    ($null -ne $cmdName -and $cmdName -match '(?i)-checks\.ps1$')
                )
                if (-not $isExecCall) { continue }
                foreach ($strAst in $cmd.FindAll({ param($n) $n -is [Management.Automation.Language.StringConstantExpressionAst] }, $true)) {
                    foreach ($c in $discoveredChecks) {
                        if ($strAst.Value.EndsWith($c, [StringComparison]::OrdinalIgnoreCase)) {
                            [void]$invokedCheckNames.Add($c)
                        }
                    }
                }
                foreach ($vAst in $cmd.FindAll({ param($n) $n -is [Management.Automation.Language.VariableExpressionAst] }, $true)) {
                    $vName = $vAst.VariablePath.UserPath
                    if ($varToCheck.ContainsKey($vName)) {
                        [void]$invokedCheckNames.Add($varToCheck[$vName])
                    }
                }
            }
        }
        $uncoveredChecks = @($discoveredChecks | Where-Object {
            ($_ -cnotin $registeredNames) -and (-not $invokedCheckNames.Contains($_))
        })
        if ($uncoveredChecks.Count -gt 0) {
            throw ('QUALITY-GATE: uncovered checks script(s): ' + ($uncoveredChecks -join ', '))
        }
    }

    # Explicit opt-in Docker smoke tests (cannot run headless without Docker Desktop images)
    $optInDockerSmokes = @('local-ci-layout-smoke.ps1', 'local-ci-ubuntu-smoke.ps1')
    $fileContents = @{}
    foreach ($pf in $allPsFiles) { $fileContents[$pf.Name] = [IO.File]::ReadAllText($pf.FullName) }
    foreach ($f in $allPsFiles) {
        if ($f.Name -cne 'quality-gate-regressions.ps1' -and $f.Name -cnotin $registeredNames -and $f.Name -cnotin $discoveredChecks) {
            if ($f.Name -cin $optInDockerSmokes) {
                $t = $null; $e = $null
                $null = [Management.Automation.Language.Parser]::ParseFile($f.FullName, [ref]$t, [ref]$e)
                if ($e -and $e.Count -gt 0) {
                    throw "QUALITY-GATE: opt-in Docker smoke test parse error in $($f.Name): $($e[0].Message)"
                }
            } else {
                $referencedByOther = $false
                foreach ($other in $allPsFiles) {
                    if ($other.Name -ceq $f.Name) { continue }
                    if ($fileContents[$other.Name].IndexOf($f.Name, [StringComparison]::OrdinalIgnoreCase) -ge 0) {
                        $referencedByOther = $true
                        break
                    }
                }
                if (-not $referencedByOther) {
                    throw "QUALITY-GATE: orphaned test script not referenced anywhere: tests/$($f.Name)"
                }
            }
        }
    }
}

Export-ModuleMember -Function Invoke-VerifyGateBatch, Assert-AllPsTestsCovered
