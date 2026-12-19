#Requires -Version 7.6
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Invoke-OptionalTrivyScan {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ProjectRoot,
        [int]$TimeoutMs = 60000
    )
    $trivyCmd = Get-Command trivy -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($null -eq $trivyCmd) {
        return [ordered]@{
            source     = $null
            dbVersion  = $null
            snapshotAt = $null
            status     = 'NOT_COVERED'
            reason     = 'TRIVY_NOT_INSTALLED'
            counts     = [ordered]@{ critical = 0; high = 0; medium = 0; low = 0 }
            findings   = @()
        }
    }

    $psi = [Diagnostics.ProcessStartInfo]::new($trivyCmd.Source)
    $psi.UseShellExecute = $false
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.StandardOutputEncoding = [Text.UTF8Encoding]::new($false)
    $psi.StandardErrorEncoding = [Text.UTF8Encoding]::new($false)
    foreach ($a in @('fs', '--format', 'json', '--quiet', '--offline-scan', '--skip-db-update', '--skip-java-db-update', $ProjectRoot)) {
        $psi.ArgumentList.Add($a)
    }

    $proc = [Diagnostics.Process]::Start($psi)
    try {
        $outTask = $proc.StandardOutput.ReadToEndAsync()
        $errTask = $proc.StandardError.ReadToEndAsync()
        if (-not $proc.WaitForExit($TimeoutMs)) {
            try { if (-not $proc.HasExited) { $proc.Kill($true) } } catch {}
            return [ordered]@{
                source     = 'trivy'
                dbVersion  = $null
                snapshotAt = [DateTimeOffset]::UtcNow.ToString('o')
                status     = 'NOT_COVERED'
                reason     = 'TRIVY_TIMEOUT'
                counts     = [ordered]@{ critical = 0; high = 0; medium = 0; low = 0 }
                findings   = @()
            }
        }
        $stdout = $outTask.GetAwaiter().GetResult()
        $stderr = $errTask.GetAwaiter().GetResult()
        if ($proc.ExitCode -ne 0 -or [string]::IsNullOrWhiteSpace($stdout)) {
            $reason = if ($stderr -match 'cannot be specified on the first run|db.*not found|database.*missing|unable to initialize') {
                'TRIVY_DB_UNAVAILABLE'
            } else {
                'TRIVY_SCAN_FAILED'
            }
            return [ordered]@{
                source     = 'trivy'
                dbVersion  = $null
                snapshotAt = [DateTimeOffset]::UtcNow.ToString('o')
                status     = 'NOT_COVERED'
                reason     = $reason
                counts     = [ordered]@{ critical = 0; high = 0; medium = 0; low = 0 }
                findings   = @()
            }
        }

        $parsed = $stdout | ConvertFrom-Json -AsHashtable
        $counts = [ordered]@{ critical = 0; high = 0; medium = 0; low = 0 }
        $vulnFindings = [Collections.Generic.List[object]]::new()
        foreach ($res in @($parsed['Results'])) {
            if ($null -eq $res -or -not ($res -is [Collections.IDictionary])) { continue }
            $target = [string]$res['Target']
            foreach ($v in @($res['Vulnerabilities'])) {
                if ($null -eq $v -or -not ($v -is [Collections.IDictionary])) { continue }
                $sev = ([string]$v['Severity']).ToUpperInvariant()
                switch ($sev) {
                    'CRITICAL' { $counts.critical++ }
                    'HIGH'     { $counts.high++ }
                    'MEDIUM'   { $counts.medium++ }
                    default    { $counts.low++ }
                }
                if ($vulnFindings.Count -lt 100) {
                    $vulnFindings.Add([ordered]@{
                        id               = [string]$v['VulnerabilityID']
                        package          = [string]$v['PkgName']
                        installedVersion = [string]$v['InstalledVersion']
                        fixedVersion     = [string]$v['FixedVersion']
                        severity         = $sev
                        target           = $target
                    })
                }
            }
        }
        $status = if (($counts.critical + $counts.high) -gt 0) { 'FAIL' } else { 'PASS' }
        return [ordered]@{
            source     = 'trivy-offline'
            dbVersion  = $null
            snapshotAt = [DateTimeOffset]::UtcNow.ToString('o')
            status     = $status
            reason     = $null
            counts     = $counts
            findings   = @($vulnFindings)
        }
    } finally {
        $proc.Dispose()
    }
}

function Get-OptionalSyftStatus {
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$ProjectRoot)
    $syftCmd = Get-Command syft -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($null -eq $syftCmd) {
        return [ordered]@{ available = $false; tool = $null; version = $null }
    }
    try {
        $verRaw = (& $syftCmd.Source version -o json 2>$null) -join "`n"
        $verObj = if ($verRaw) { $verRaw | ConvertFrom-Json -AsHashtable } else { @{} }
        return [ordered]@{
            available = $true
            tool      = 'syft'
            version   = [string]$verObj['version']
        }
    } catch {
        return [ordered]@{ available = $true; tool = 'syft'; version = 'unknown' }
    }
}
