#Requires -Version 7.6
[CmdletBinding()]
param(
    [string]$RepoRoot,
    [string]$TempRoot = [IO.Path]::GetTempPath(),
    [string]$RulesPath,
    [switch]$RequireSemgrep,
    [switch]$OfflineOnly,
    [ValidateRange(5, 600)][int]$TimeoutSeconds = 90,
    [switch]$Json
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$utf8 = [Text.UTF8Encoding]::new($false)

if ([string]::IsNullOrWhiteSpace($RepoRoot)) {
    $RepoRoot = Split-Path -Parent $PSScriptRoot
}
$repoRootFull = [IO.Path]::GetFullPath((Resolve-Path -LiteralPath $RepoRoot -ErrorAction Stop).ProviderPath).TrimEnd('\', '/')
if ([string]::IsNullOrWhiteSpace($RulesPath)) {
    $RulesPath = Join-Path $repoRootFull 'config/sast-rules.yaml'
}
$rulesFull = [IO.Path]::GetFullPath($RulesPath)
if (-not (Test-Path -LiteralPath $rulesFull -PathType Leaf)) {
    throw "SAST_RULES_MISSING:$rulesFull"
}

if ([string]::IsNullOrWhiteSpace($TempRoot) -or -not [IO.Path]::IsPathRooted($TempRoot) -or -not (Test-Path -LiteralPath $TempRoot -PathType Container)) {
    throw 'SAST_TEMPROOT_INVALID'
}
function Assert-NoReparseAncestors([string]$TargetPath) {
    $full = [IO.Path]::GetFullPath($TargetPath)
    $pathRoot = [IO.Path]::GetPathRoot($full)
    if ([string]::IsNullOrWhiteSpace($pathRoot)) { throw "SAST_PATH_INVALID:$full" }
    $cursor = $pathRoot
    foreach ($part in @($full.Substring($pathRoot.Length) -split '[\\/]')) {
        if ([string]::IsNullOrWhiteSpace($part)) { continue }
        $cursor = Join-Path $cursor $part
        $item = Get-Item -LiteralPath $cursor -Force -ErrorAction SilentlyContinue
        if ($null -eq $item) { break }
        if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
            throw 'SAST_TEMPROOT_REPARSE_FORBIDDEN'
        }
    }
}

Assert-NoReparseAncestors -TargetPath $TempRoot
$workspace = [IO.Path]::GetFullPath((Resolve-Path -LiteralPath $TempRoot).ProviderPath).TrimEnd('\', '/')
$sep = [IO.Path]::DirectorySeparatorChar
if ([string]::Equals($workspace, $repoRootFull, [StringComparison]::OrdinalIgnoreCase) -or
    $workspace.StartsWith($repoRootFull + $sep, [StringComparison]::OrdinalIgnoreCase) -or
    $repoRootFull.StartsWith($workspace + $sep, [StringComparison]::OrdinalIgnoreCase) -or
    (Test-Path -LiteralPath (Join-Path $workspace '.git'))) {
    throw 'SAST_TEMPROOT_INSIDE_REPO_FORBIDDEN'
}

$expectedRules = [ordered]@{
    'python-vulnerable.py'     = 'df.python.tainted-eval'
    'typescript-vulnerable.ts' = 'df.typescript.tainted-eval'
    'go-vulnerable.go'         = 'df.go.sql-injection-sprintf'
    'java-vulnerable.java'     = 'df.java.sql-injection-concat'
    'dotnet-vulnerable.cs'     = 'df.csharp.sql-injection-concat'
}

$rulesText = [IO.File]::ReadAllText($rulesFull, $utf8).Replace("`r`n", "`n")
$ruleBlocks = @{}
$blockMatches = [regex]::Matches($rulesText, '(?ms)^\s*-\s*id:\s*(\S+)\s*\n(.*?)(?=^\s*-\s*id:|\z)')
foreach ($m in $blockMatches) {
    $id = $m.Groups[1].Value.Trim()
    if ($ruleBlocks.ContainsKey($id)) { throw "SAST_RULE_DUPLICATE:$id" }
    $ruleBlocks[$id] = $m.Groups[2].Value
}
foreach ($ruleId in $expectedRules.Values) {
    if (-not $ruleBlocks.ContainsKey($ruleId)) { throw "SAST_RULE_MISSING:$ruleId" }
    $blk = $ruleBlocks[$ruleId]
    if ($blk -notmatch '(?m)^\s*severity:\s*ERROR\s*$') { throw "SAST_RULE_SEVERITY_INVALID:$ruleId" }
    if ($blk -notmatch '(?m)^\s*(pattern-sinks|patterns):\s*$') { throw "SAST_RULE_STRUCTURE_INVALID:$ruleId" }
}

$sandbox = Join-Path $workspace ('df-sast-canaries-' + [guid]::NewGuid().ToString('N').Substring(0, 16))
[void][IO.Directory]::CreateDirectory($sandbox)

function Write-Canary([string]$Name, [string]$Content) {
    [IO.File]::WriteAllText((Join-Path $sandbox $Name), $Content.Replace("`r`n", "`n") + "`n", $utf8)
}

function Invoke-SemgrepBounded {
    param(
        [Parameter(Mandatory)][string]$Executable,
        [Parameter(Mandatory)][string[]]$Arguments,
        [int]$TimeoutSec = 90
    )
    $psi = [Diagnostics.ProcessStartInfo]::new()
    $psi.FileName = $Executable
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.StandardOutputEncoding = [Text.Encoding]::UTF8
    $psi.StandardErrorEncoding = [Text.Encoding]::UTF8
    foreach ($a in $Arguments) { $psi.ArgumentList.Add($a) }
    $proc = [Diagnostics.Process]::new()
    $proc.StartInfo = $psi
    try {
        if (-not $proc.Start()) { throw 'SEMGREP_START_FAILED' }
        $outTask = $proc.StandardOutput.ReadToEndAsync()
        $errTask = $proc.StandardError.ReadToEndAsync()
        if (-not $proc.WaitForExit($TimeoutSec * 1000)) {
            try { $proc.Kill($true) } catch { }
            $null = $proc.WaitForExit(5000)
            throw "SEMGREP_TIMEOUT:${TimeoutSec}s"
        }
        $proc.WaitForExit()
        $null = $outTask.Wait(5000)
        $null = $errTask.Wait(5000)
        $stdout = if ($outTask.Status -eq [Threading.Tasks.TaskStatus]::RanToCompletion) { $outTask.GetAwaiter().GetResult() } else { '' }
        $stderr = if ($errTask.Status -eq [Threading.Tasks.TaskStatus]::RanToCompletion) { $errTask.GetAwaiter().GetResult() } else { '' }
        return [pscustomobject]@{ ExitCode = $proc.ExitCode; Output = $stdout; Error = $stderr }
    } finally {
        $proc.Dispose()
    }
}

try {
    $canaries = [ordered]@{
        'python-vulnerable.py' = @'
from flask import request

def handler():
    return eval(request.args.get("expression", ""))
'@
        'python-safe.py' = @'
import ast
from flask import request

def handler():
    return ast.literal_eval(request.args.get("expression", ""))
'@
        'typescript-vulnerable.ts' = @'
export function handler(req: { query: { expression: string } }): unknown {
  return eval(req.query.expression);
}
'@
        'typescript-safe.ts' = @'
export function handler(req: { query: { payload: string } }): unknown {
  return JSON.parse(req.query.payload);
}
'@
        'go-vulnerable.go' = @'
package main
import ("database/sql"; "fmt"; "net/http")
func handler(w http.ResponseWriter, r *http.Request, db *sql.DB) {
    query := fmt.Sprintf("SELECT * FROM users WHERE name = '%s'", r.URL.Query().Get("name"))
    _, _ = db.Query(query)
}
'@
        'go-safe.go' = @'
package main
import ("database/sql"; "net/http")
func handler(w http.ResponseWriter, r *http.Request, db *sql.DB) {
    _, _ = db.Query("SELECT * FROM users WHERE name = ?", r.URL.Query().Get("name"))
}
'@
        'java-vulnerable.java' = @'
import java.sql.Connection;
import java.sql.Statement;
import jakarta.servlet.http.HttpServletRequest;
class Canary {
    void handler(HttpServletRequest request, Connection connection) throws Exception {
        String name = request.getParameter("name");
        Statement statement = connection.createStatement();
        statement.executeQuery("SELECT * FROM users WHERE name = '" + name + "'");
    }
}
'@
        'java-safe.java' = @'
import java.sql.Connection;
import java.sql.PreparedStatement;
import jakarta.servlet.http.HttpServletRequest;
class Canary {
    void handler(HttpServletRequest request, Connection connection) throws Exception {
        String name = request.getParameter("name");
        PreparedStatement statement = connection.prepareStatement("SELECT * FROM users WHERE name = ?");
        statement.setString(1, name);
        statement.executeQuery();
    }
}
'@
        'dotnet-vulnerable.cs' = @'
using System.Data.SqlClient;
class Probe {
    void Run(string input) {
        string query = "SELECT * FROM Users WHERE Name = '" + input + "'";
        var command = new SqlCommand(query);
    }
}
'@
        'dotnet-safe.cs' = @'
using System.Data.SqlClient;
class Probe {
    void Run(string input) {
        const string query = "SELECT * FROM Users WHERE Name = @name";
        var command = new SqlCommand(query);
        command.Parameters.AddWithValue("@name", input);
    }
}
'@
    }
    foreach ($kv in $canaries.GetEnumerator()) {
        Write-Canary -Name $kv.Key -Content $kv.Value
    }

    # Offline structural canary contract verification (ensures all 5 vulnerable/safe pairs stay distinct).
    $offlineChecks = [ordered]@{
        'python-vulnerable.py'     = '(?<!literal_)\beval\('
        'typescript-vulnerable.ts' = '\beval\('
        'go-vulnerable.go'         = 'fmt\.Sprintf\("SELECT'
        'java-vulnerable.java'     = 'executeQuery\("SELECT'
        'dotnet-vulnerable.cs'     = 'string\s+query\s*=\s*"SELECT.*"\s*\+\s*input'
    }
    $offlineSafe = [ordered]@{
        'python-safe.py'     = '(?<!literal_)\beval\('
        'typescript-safe.ts' = '\beval\('
        'go-safe.go'         = 'fmt\.Sprintf\("SELECT'
        'java-safe.java'     = 'executeQuery\("SELECT'
        'dotnet-safe.cs'     = 'string\s+query\s*=\s*"SELECT.*"\s*\+\s*input'
    }
    foreach ($kv in $offlineChecks.GetEnumerator()) {
        $txt = [IO.File]::ReadAllText((Join-Path $sandbox $kv.Key), $utf8)
        if ($txt -notmatch $kv.Value) { throw "SAST_CANARY_VULN_INVALID:$($kv.Key)" }
    }
    foreach ($kv in $offlineSafe.GetEnumerator()) {
        $txt = [IO.File]::ReadAllText((Join-Path $sandbox $kv.Key), $utf8)
        if ($txt -match $kv.Value) { throw "SAST_CANARY_SAFE_INVALID:$($kv.Key)" }
    }

    $semgrepCmd = if ($OfflineOnly) { $null } else { Get-Command semgrep -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1 }
    if ($RequireSemgrep -and $null -eq $semgrepCmd) {
        throw 'SEMGREP_REQUIRED_BUT_MISSING'
    }

    $mode = 'offline_structural'
    $findingsByFile = @{}
    if ($null -ne $semgrepCmd) {
        $mode = 'semgrep_live'
        $resFile = Join-Path $sandbox 'results.json'
        $scanArgs = @('scan', '--config', $rulesFull, '--metrics=off', '--no-git-ignore', '--exclude', '.git', '--json', '--output', $resFile, $sandbox)
        $scanRes = Invoke-SemgrepBounded -Executable $semgrepCmd.Source -Arguments $scanArgs -TimeoutSec $TimeoutSeconds
        if ($scanRes.ExitCode -ne 0) {
            throw "SEMGREP_SCAN_FAILED:$($scanRes.ExitCode)"
        }
        $parsed = [IO.File]::ReadAllText($resFile, $utf8) | ConvertFrom-Json -ErrorAction Stop
        if ($parsed.PSObject.Properties['errors'] -and @($parsed.errors).Count -gt 0) {
            throw "SEMGREP_SCAN_ERRORS:$(@($parsed.errors).Count)"
        }
        foreach ($f in @($parsed.results)) {
            $name = [IO.Path]::GetFileName([string]$f.path)
            if (-not $findingsByFile.ContainsKey($name)) { $findingsByFile[$name] = [Collections.Generic.List[string]]::new() }
            $findingsByFile[$name].Add([string]$f.check_id)
        }
        foreach ($kv in $expectedRules.GetEnumerator()) {
            $vName = $kv.Key
            $wantRule = $kv.Value
            if (-not $findingsByFile.ContainsKey($vName)) {
                throw "SAST_CANARY_MISSED:$vName"
            }
            $matchedRule = @($findingsByFile[$vName] | Where-Object { $_ -ceq $wantRule -or $_.EndsWith(".$wantRule", [StringComparison]::Ordinal) })
            if ($matchedRule.Count -eq 0) {
                throw "SAST_CANARY_WRONG_RULE:${vName}:want=$wantRule"
            }
        }
        foreach ($sName in $offlineSafe.Keys) {
            if ($findingsByFile.ContainsKey($sName) -and $findingsByFile[$sName].Count -gt 0) {
                throw "SAST_CANARY_FALSE_POSITIVE:$sName"
            }
        }
        $posFiles = @($offlineChecks.Keys | ForEach-Object { Join-Path $sandbox $_ })
        $posOut = Join-Path $sandbox 'positive.json'
        $posRes = Invoke-SemgrepBounded -Executable $semgrepCmd.Source -Arguments (@('scan', '--config', $rulesFull, '--metrics=off', '--no-git-ignore', '--exclude', '.git', '--json', '--error', '--output', $posOut) + $posFiles) -TimeoutSec $TimeoutSeconds
        if ($posRes.ExitCode -ne 1) {
            throw "SAST_CANARY_ERROR_EXIT_UNEXPECTED:$($posRes.ExitCode)"
        }
        $posParsed = [IO.File]::ReadAllText($posOut, $utf8) | ConvertFrom-Json -ErrorAction Stop
        if ($posParsed.PSObject.Properties['errors'] -and @($posParsed.errors).Count -gt 0) {
            throw "SAST_CANARY_POSITIVE_ERRORS:$(@($posParsed.errors).Count)"
        }
    }

    $report = [ordered]@{
        schema       = 'df-sast-canaries/v1'
        status       = 'pass'
        mode         = $mode
        rulesChecked = $expectedRules.Count
        canaries     = $canaries.Count
        rulesPath    = $rulesFull
    }
    if ($Json) {
        $report | ConvertTo-Json -Depth 4
    } else {
        Write-Output "SAST-CANARIES=PASS (mode=$mode; rules=$($expectedRules.Count); canaries=$($canaries.Count))"
    }
    } finally {
    if (Test-Path -LiteralPath $sandbox -PathType Container) {
        $resolvedSandbox = [IO.Path]::GetFullPath((Resolve-Path -LiteralPath $sandbox).ProviderPath).TrimEnd('\', '/')
        $prefix = $workspace + $sep
        if ($resolvedSandbox.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) {
            $item = Get-Item -LiteralPath $resolvedSandbox -Force
            if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0) {
                Remove-Item -LiteralPath $resolvedSandbox -Recurse -Force -ErrorAction Stop
            }
        }
    }
}
exit 0
