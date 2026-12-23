#Requires -Version 7.6
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Get-TrivyDbMetadata {
    param([Parameter(Mandatory)][string]$TrivySource)
    $meta = [ordered]@{ dbVersion = $null; snapshotAt = $null }
    $psi = [Diagnostics.ProcessStartInfo]::new($TrivySource)
    $psi.UseShellExecute = $false
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.StandardOutputEncoding = [Text.UTF8Encoding]::new($false)
    foreach ($a in @('--version', '--format', 'json')) { $psi.ArgumentList.Add($a) }
    $p = $null
    try {
        $p = [Diagnostics.Process]::Start($psi)
        $outTask = $p.StandardOutput.ReadToEndAsync()
        $errTask = $p.StandardError.ReadToEndAsync()
        if (-not $p.WaitForExit(5000)) {
            try { if (-not $p.HasExited) { $p.Kill($true) } } catch {}
            try { [void][Threading.Tasks.Task]::WaitAll([Threading.Tasks.Task[]]@($outTask, $errTask), 2000) } catch {}
        } elseif ($p.ExitCode -eq 0) {
            if ([Threading.Tasks.Task]::WaitAll([Threading.Tasks.Task[]]@($outTask, $errTask), 2000)) {
                $null = $errTask.Result
                $obj = ($outTask.Result) | ConvertFrom-Json -AsHashtable
                $vdb = if ($obj -is [Collections.IDictionary]) { $obj['VulnerabilityDB'] } else { $null }
                if ($vdb -is [Collections.IDictionary]) {
                    $updated = [string]$vdb['UpdatedAt']
                    $meta.dbVersion = "v$($vdb['Version'])"
                    if (-not [string]::IsNullOrWhiteSpace($updated)) { $meta.snapshotAt = $updated }
                }
            }
        }
    } catch {
        # Best effort metadata lookup
    } finally {
        if ($null -ne $p) { $p.Dispose() }
    }
    return $meta
}

function Invoke-OptionalTrivyScan {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ProjectRoot,
        [int]$TimeoutMs = 60000
    )
    $trivyCmd = Get-Command trivy -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($null -eq $trivyCmd) {
        return [ordered]@{
            source        = $null
            dbVersion     = $null
            snapshotAt    = $null
            status        = 'NOT_COVERED'
            reason        = 'TRIVY_NOT_INSTALLED'
            counts        = [ordered]@{ critical = 0; high = 0; medium = 0; low = 0 }
            totalFindings = 0
            truncated     = $false
            findings      = @()
        }
    }

    $psi = [Diagnostics.ProcessStartInfo]::new($trivyCmd.Source)
    $psi.UseShellExecute = $false
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.StandardOutputEncoding = [Text.UTF8Encoding]::new($false)
    $psi.StandardErrorEncoding = [Text.UTF8Encoding]::new($false)
    $trivyArgs = @(
        'fs', '--format', 'json', '--quiet', '--scanners', 'vuln',
        '--offline-scan', '--skip-db-update', '--skip-java-db-update',
        '--skip-version-check', '--skip-check-update', '--skip-vex-repo-update',
        '--skip-dirs', '.git', '--skip-dirs', '.worktrees', '--skip-dirs', 'node_modules',
        $ProjectRoot
    )
    foreach ($a in $trivyArgs) {
        $psi.ArgumentList.Add($a)
    }

    $proc = [Diagnostics.Process]::Start($psi)
    try {
        $outTask = $proc.StandardOutput.ReadToEndAsync()
        $errTask = $proc.StandardError.ReadToEndAsync()
        if (-not $proc.WaitForExit($TimeoutMs)) {
            try { if (-not $proc.HasExited) { $proc.Kill($true) } } catch {}
            return [ordered]@{
                source        = 'trivy-offline'
                dbVersion     = $null
                snapshotAt    = $null
                status        = 'NOT_COVERED'
                reason        = 'TRIVY_TIMEOUT'
                counts        = [ordered]@{ critical = 0; high = 0; medium = 0; low = 0 }
                totalFindings = 0
                truncated     = $false
                findings      = @()
            }
        }
        $stdout = $outTask.GetAwaiter().GetResult()
        $stderr = $errTask.GetAwaiter().GetResult()
        if ($proc.ExitCode -ne 0 -or [string]::IsNullOrWhiteSpace($stdout)) {
            $reason = if ($stderr -match 'cannot be specified on the first run|db.*not found|database.*missing|metadata\.json|java db|vulnerability db|failed to download.*db') {
                'TRIVY_DB_UNAVAILABLE'
            } else {
                'TRIVY_SCAN_FAILED'
            }
            return [ordered]@{
                source        = 'trivy-offline'
                dbVersion     = $null
                snapshotAt    = $null
                status        = 'NOT_COVERED'
                reason        = $reason
                counts        = [ordered]@{ critical = 0; high = 0; medium = 0; low = 0 }
                totalFindings = 0
                truncated     = $false
                findings      = @()
            }
        }

        $dbMeta = Get-TrivyDbMetadata -TrivySource $trivyCmd.Source
        $parsed = $stdout | ConvertFrom-Json -AsHashtable
        $counts = [ordered]@{ critical = 0; high = 0; medium = 0; low = 0 }
        $allFindings = [Collections.Generic.List[object]]::new()
        $resultsArr = if ($parsed -is [Collections.IDictionary]) { @($parsed['Results']) } else { @() }
        foreach ($res in $resultsArr) {
            if ($null -eq $res -or -not ($res -is [Collections.IDictionary])) { continue }
            $target = [string]$res['Target']
            foreach ($v in @($res['Vulnerabilities'])) {
                if ($null -eq $v -or -not ($v -is [Collections.IDictionary])) { continue }
                $sev = ([string]$v['Severity']).ToUpperInvariant()
                $sevRank = 3
                switch ($sev) {
                    'CRITICAL' { $counts.critical++; $sevRank = 0 }
                    'HIGH'     { $counts.high++; $sevRank = 1 }
                    'MEDIUM'   { $counts.medium++; $sevRank = 2 }
                    default    { $counts.low++; $sevRank = 3 }
                }
                $allFindings.Add([ordered]@{
                    sevRank          = $sevRank
                    id               = [string]$v['VulnerabilityID']
                    package          = [string]$v['PkgName']
                    installedVersion = [string]$v['InstalledVersion']
                    fixedVersion     = [string]$v['FixedVersion']
                    severity         = $sev
                    target           = $target
                })
            }
        }
        # Prioritize CRITICAL/HIGH before truncating at 100 so severe vulns can never be dropped silently.
        $sorted = @($allFindings | Sort-Object { [int]$_['sevRank'] }, { [string]$_['id'] })
        $totalCount = $sorted.Count
        $limited = if ($totalCount -gt 100) { @($sorted[0..99]) } else { $sorted }
        $cleanFindings = [Collections.Generic.List[object]]::new()
        foreach ($item in $limited) {
            $cleanFindings.Add([ordered]@{
                id               = $item['id']
                package          = $item['package']
                installedVersion = $item['installedVersion']
                fixedVersion     = $item['fixedVersion']
                severity         = $item['severity']
                target           = $item['target']
            })
        }
        $status = if (($counts.critical + $counts.high) -gt 0) { 'FAIL' } else { 'PASS' }
        return [ordered]@{
            source        = 'trivy-offline'
            dbVersion     = $dbMeta.dbVersion
            snapshotAt    = $dbMeta.snapshotAt
            status        = $status
            reason        = $null
            counts        = $counts
            totalFindings = $totalCount
            truncated     = ($totalCount -gt $cleanFindings.Count)
            findings      = @($cleanFindings)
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
