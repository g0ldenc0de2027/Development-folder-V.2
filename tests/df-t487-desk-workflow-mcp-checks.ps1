#Requires -Version 7.6
param(
    [string]$V2Root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$script:T487Utf8 = [Text.UTF8Encoding]::new($false)
$script:T487Pass = 0
$script:T487Fail = 0

function Write-T487Check {
    param([bool]$Condition, [string]$Name)
    if ($Condition) {
        $script:T487Pass++
        Write-Host "PASS: $Name"
    } else {
        $script:T487Fail++
        Write-Host "FAIL: $Name"
    }
}

function Get-T487SourceText {
    param([Parameter(Mandatory)][string]$RelativePath)
    return [IO.File]::ReadAllText((Join-Path $V2Root $RelativePath), $script:T487Utf8)
}

function Get-T487FunctionText {
    param(
        [Parameter(Mandatory)][string]$FilePath,
        [Parameter(Mandatory)][string]$FunctionName
    )
    $tokens = $null
    $parseErrors = $null
    $ast = [System.Management.Automation.Language.Parser]::ParseFile($FilePath, [ref]$tokens, [ref]$parseErrors)
    if ($null -ne $parseErrors -and $parseErrors.Count -gt 0) {
        throw "T487_SOURCE_PARSE_ERROR:$FilePath"
    }
    $found = @($ast.FindAll({
        param($node)
        $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -ceq $FunctionName
    }, $true))
    if ($found.Count -eq 0) { throw "T487_FUNCTION_NOT_FOUND:$FunctionName" }
    return $found[0].Extent.Text
}

function Test-T487HasTryCatch {
    param([Parameter(Mandatory)][string]$Text)
    $tokens = $null
    $parseErrors = $null
    $ast = [System.Management.Automation.Language.Parser]::ParseInput($Text, [ref]$tokens, [ref]$parseErrors)
    return (@($ast.FindAll({ param($node) $node -is [System.Management.Automation.Language.TryStatementAst] }, $true)).Count -gt 0)
}

function Get-T487ThrownMessage {
    param([Parameter(Mandatory)][scriptblock]$Action)
    try {
        & $Action | Out-Null
        return ''
    } catch {
        return ([string]$_.Exception.Message + ' ' + [string](($_ | Out-String)))
    }
}

function Get-T487SwitchClauseBody {
    param(
        [Parameter(Mandatory)][string]$Text,
        [Parameter(Mandatory)][string]$Label
    )
    $lines = $Text -split "`n"
    $start = -1
    for ($idx = 0; $idx -lt $lines.Count; $idx++) {
        if ($lines[$idx] -match ("^\s*'" + [regex]::Escape($Label) + "'\s*\{")) {
            $start = $idx
            break
        }
    }
    if ($start -lt 0) { return '' }
    $depth = 0
    $end = $start
    for ($idx = $start; $idx -lt $lines.Count; $idx++) {
        foreach ($ch in $lines[$idx].ToCharArray()) {
            if ($ch -eq '{') { $depth++ }
            elseif ($ch -eq '}') {
                $depth--
                if ($depth -eq 0) { $end = $idx; break }
            }
        }
        if ($depth -eq 0) { break }
    }
    return ($lines[$start..$end] -join "`n")
}

function Invoke-T487McpStdio {
    param([Parameter(Mandatory)][string]$RequestLine)
    $pwshExe = (Get-Process -Id $PID).Path
    $mcpScript = (Resolve-Path -LiteralPath (Join-Path $V2Root 'scripts/df-mcp.ps1')).Path
    $psi = [Diagnostics.ProcessStartInfo]::new($pwshExe)
    $psi.UseShellExecute = $false
    $psi.RedirectStandardInput = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.StandardOutputEncoding = $script:T487Utf8
    $psi.StandardErrorEncoding = $script:T487Utf8
    foreach ($name in @($psi.Environment.Keys)) {
        if ($name.StartsWith('GIT_', [StringComparison]::OrdinalIgnoreCase)) { $null = $psi.Environment.Remove($name) }
    }
    foreach ($arg in @('-NoLogo', '-NoProfile', '-NonInteractive', '-File', $mcpScript)) {
        $psi.ArgumentList.Add($arg)
    }
    $proc = [Diagnostics.Process]::Start($psi)
    try {
        $proc.StandardInput.WriteLine($RequestLine)
        $proc.StandardInput.Flush()
        $proc.StandardInput.Close()
        $stdoutTask = $proc.StandardOutput.ReadToEndAsync()
        $stderrTask = $proc.StandardError.ReadToEndAsync()
        if (-not $proc.WaitForExit(60000)) {
            try { if (-not $proc.HasExited) { $proc.Kill($true) } } catch { [void]$_.Exception.Message }
            throw 'T487_MCP_STDIO_TIMEOUT'
        }
        return [pscustomobject]@{
            ExitCode = $proc.ExitCode
            StdOut   = $stdoutTask.GetAwaiter().GetResult()
            StdErr   = $stderrTask.GetAwaiter().GetResult()
        }
    } finally {
        $proc.Dispose()
    }
}

$deskModulePath = Join-Path $V2Root 'scripts/lib/OperatorDesk.psm1'
$workflowModulePath = Join-Path $V2Root 'scripts/lib/StudioWorkflow.psm1'
$velocityModulePath = Join-Path $V2Root 'scripts/lib/ProjectVelocity.psm1'
$mcpModulePath = Join-Path $V2Root 'scripts/lib/DfMcp.psm1'
$lifecyclePath = Join-Path $V2Root 'scripts/lib/OperatorDeskLifecycle.ps1'

$tempRoot = [IO.Path]::GetFullPath([IO.Path]::Combine([IO.Path]::GetTempPath(), ('df-t487-' + [guid]::NewGuid().ToString('N'))))
$tempCreated = $false

try {
    Import-Module $deskModulePath -Force
    Import-Module $workflowModulePath -Force
    Import-Module $velocityModulePath -Force
    $mcpModule = Import-Module $mcpModulePath -Force -PassThru

    [void][IO.Directory]::CreateDirectory($tempRoot)
    $tempCreated = $true

    $deskRoot = Join-Path $tempRoot 'desk-root'
    $projStrict = Join-Path $tempRoot 'proj-strict'
    [void][IO.Directory]::CreateDirectory($projStrict)
    [IO.File]::WriteAllText((Join-Path $projStrict '.etalon.json'), '{"schemaVersion":1,"projectId":"t487-proj","tier":"C3","ndaLevel":"strict-local-only"}' + "`n", $script:T487Utf8)
    $deskThread = New-DfDeskThread -DataRoot $deskRoot -ProjectRoot $projStrict -Title 'T487 DESK-01 thread'

    # DESK-01: strict DispatchId format and canonical containment under <threadDir>/dispatches/
    foreach ($badDispatchId in @('../../t2/dispatches/DSP-0001', 'DSP-1/../2')) {
        $err = Get-T487ThrownMessage -Action {
            Invoke-DfDeskCollectResponse -DataRoot $deskRoot -ThreadId $deskThread.thread_id -AgentId 'chatgpt' -DispatchId $badDispatchId -ResponseText 'T487 probe'
        }
        Write-T487Check ($err.Contains('DESK_INVALID_DISPATCH_ID') -or $err.Contains('DESK_PATH_TRAVERSAL')) ("DESK-01: Invoke-DfDeskCollectResponse rejects traversal DispatchId '$badDispatchId'")
    }

    # DESK-02: Export-DfDeskThreadToGit blocks STOPPED/KILLED/CANCELLED/KILL_SWITCH threads
    $exportFn = Get-T487FunctionText -FilePath $lifecyclePath -FunctionName 'Export-DfDeskThreadToGit'
    Write-T487Check ($exportFn.Contains('DESK_EXPORT_BLOCKED_KILL_SWITCH')) 'DESK-02: Export-DfDeskThreadToGit defines DESK_EXPORT_BLOCKED_KILL_SWITCH'
    Write-T487Check (
        $exportFn.Contains('STOPPED') -and $exportFn.Contains('KILLED') -and
        $exportFn.Contains('CANCELLED') -and $exportFn.Contains('KILL_SWITCH')
    ) 'DESK-02: Export-DfDeskThreadToGit covers STOPPED/KILLED/CANCELLED/KILL_SWITCH'

    $killedThread = New-DfDeskThread -DataRoot $deskRoot -ProjectRoot $projStrict -Title 'T487 DESK-02 killed thread' -TaskId 'T-487'
    $killedMetaPath = Join-Path $killedThread.threadDir 'thread.meta.json'
    $killedMeta = [IO.File]::ReadAllText($killedMetaPath, $script:T487Utf8) | ConvertFrom-Json -AsHashtable
    $killedMeta['state'] = 'KILLED'
    $killedMeta['status'] = 'KILLED'
    $killedMeta['decisions'] = @(@{ decision = 'KILL_SWITCH'; gate_type = 'G4_SPEC'; decision_id = 'DEC-KILL'; operation_key = 'op-kill'; permit_id = ''; target_sha256 = '' })
    [IO.File]::WriteAllText($killedMetaPath, ($killedMeta | ConvertTo-Json -Depth 20) + "`n", $script:T487Utf8)
    $killErr = Get-T487ThrownMessage -Action {
        Export-DfDeskThreadToGit -DataRoot $deskRoot -ProjectRoot $projStrict -ThreadId $killedThread.thread_id -TaskId 'T-487' -DryRun
    }
    Write-T487Check ($killErr.Contains('DESK_EXPORT_BLOCKED_KILL_SWITCH')) 'DESK-02: Export-DfDeskThreadToGit rejects KILLED/KILL_SWITCH thread with DESK_EXPORT_BLOCKED_KILL_SWITCH'

    # DESK-03: Invoke-DfDeskPurge never blindly deletes live SQLite -wal/-shm sidecars and wraps cleanup in try/catch
    $purgeFn = Get-T487FunctionText -FilePath $lifecyclePath -FunctionName 'Invoke-DfDeskPurge'
    $blindSidecarLoop = $purgeFn -match "(?s)foreach\s*\([^)]*'-wal'[^)]*'-shm'[^)]*\)\s*\{(?:(?!\bif\b|\btry\b).)*?Remove-Item"
    $blindSidecarLiteral = $purgeFn -match '(?i)Remove-Item[^\r\n]*[''"]-(?:wal|shm)[''"]'
    Write-T487Check ((-not $blindSidecarLoop) -and (-not $blindSidecarLiteral)) 'DESK-03: Invoke-DfDeskPurge has no blind -wal/-shm sidecar deletion'
    Write-T487Check (Test-T487HasTryCatch -Text $purgeFn) 'DESK-03: Invoke-DfDeskPurge wraps staged cleanup in try/catch'

    # DESK-04: pin hash validation, leaf reparse-point rejection, strict-local-only cloud vendor block
    $dispatchSource = Get-T487SourceText 'scripts/lib/OperatorDeskDispatch.ps1'
    Write-T487Check ($dispatchSource.Contains('PINNED_HASH_INVALID')) 'DESK-04: OperatorDeskDispatch.ps1 rejects null/empty KB pin hash with PINNED_HASH_INVALID'
    Write-T487Check ($dispatchSource -match '(?i)(ReparsePoint|SymbolicLink|LinkType)') 'DESK-04: OperatorDeskDispatch.ps1 rejects leaf reparse points'
    Write-T487Check ($dispatchSource.Contains('DESK_STRICT_LOCAL_BLOCKS_CLOUD')) 'DESK-04: OperatorDeskDispatch.ps1 defines DESK_STRICT_LOCAL_BLOCKS_CLOUD'
    $exchangeRoot = Join-Path $tempRoot 'exchange'
    [void][IO.Directory]::CreateDirectory($exchangeRoot)
    $cloudErr = Get-T487ThrownMessage -Action {
        Invoke-DfDeskDispatch -DataRoot $deskRoot -ProjectRoot $projStrict -ThreadId $deskThread.thread_id -Prompt 'T487 cloud vendor probe' -AgentIds @('chatgpt') -ExchangeRoot $exchangeRoot -DryRun
    }
    Write-T487Check ($cloudErr.Contains('DESK_STRICT_LOCAL_BLOCKS_CLOUD')) 'DESK-04: Invoke-DfDeskDispatch blocks cloud vendor in strict-local-only mode'

    # DESK-05: Assert-DfDeskSafeDataRoot rejects cloud-sync data roots
    foreach ($cloudRoot in @(
        'C:\Users\demo\OneDrive - Personal\df-desk',
        'C:\Users\demo\Dropbox\df-desk',
        'C:\Users\demo\Google Drive\df-desk',
        'C:\Users\demo\YandexDisk\df-desk'
    )) {
        $cloudRootErr = Get-T487ThrownMessage -Action {
            Assert-DfDeskSafeDataRoot -DataRoot $cloudRoot
        }
        Write-T487Check ($cloudRootErr.Contains('DESK_UNSAFE_CLOUD_SYNC_OR_UNC_DATA_ROOT')) ("DESK-05: Assert-DfDeskSafeDataRoot rejects '$cloudRoot'")
    }

    # WF-01: empty gate checks aggregate is NOT_COVERED, not PASS
    $emptyAggregate = Test-DfGateChecksAggregate -Checks @()
    $emptyAggregateOk = ($emptyAggregate.status -ceq 'NOT_COVERED') -and
        ($emptyAggregate.passed -eq $false) -and
        ($null -ne $emptyAggregate.PSObject.Properties['total']) -and
        ($emptyAggregate.total -eq 0)
    Write-T487Check $emptyAggregateOk 'WF-01: Test-DfGateChecksAggregate -Checks @() returns NOT_COVERED/passed=false/total=0'

    # WF-02: .mjs test files are scanned; fake Write-Output PASS:.ps1 is rejected
    $mjsProj = Join-Path $tempRoot 'oracle-mjs'
    [void][IO.Directory]::CreateDirectory((Join-Path $mjsProj 'tests'))
    $mjsTestSource = (@(
        "import assert from 'node:assert/strict';",
        "import { test } from 'node:test';",
        "test('arithmetic invariant', () => {",
        "  assert.strictEqual(2 + 2, 4);",
        "  assert.notStrictEqual(2 + 2, 5);",
        "});",
        ''
    ) -join "`n")
    [IO.File]::WriteAllText((Join-Path $mjsProj 'tests/real.test.mjs'), $mjsTestSource, $script:T487Utf8)
    $mjsAudit = Invoke-DfTestOracleAudit -ProjectRoot $mjsProj -TargetPaths @('tests') -Strict
    Write-T487Check ($mjsAudit.scannedFiles -ge 1 -and $mjsAudit.status -ceq 'pass' -and $mjsAudit.errorCount -eq 0) 'WF-02: Invoke-DfTestOracleAudit scans real node:assert .mjs test file'

    $fakeProj = Join-Path $tempRoot 'oracle-fake'
    [void][IO.Directory]::CreateDirectory((Join-Path $fakeProj 'tests'))
    [IO.File]::WriteAllText((Join-Path $fakeProj 'tests/fake-checks.ps1'), "Write-Output 'PASS: fake'`n", $script:T487Utf8)
    $fakeAudit = Invoke-DfTestOracleAudit -ProjectRoot $fakeProj -TargetPaths @('tests') -Strict
    Write-T487Check ($fakeAudit.status -ceq 'fail' -and $fakeAudit.errorCount -ge 1) "WF-02: Invoke-DfTestOracleAudit rejects fake Write-Output 'PASS: fake' .ps1"

    # WF-03: high-trust path canonicalization and escape detection
    $highTrust = Test-DfHighTrustChange -ChangedPaths @('src/../rules/policy-lock.json', '/scripts/quality-gate.ps1')
    Write-T487Check ($highTrust.status -ceq 'HIGH_TRUST_CHANGE' -and $highTrust.count -ge 2) 'WF-03: Test-DfHighTrustChange canonicalizes traversal/absolute paths as HIGH_TRUST_CHANGE'

    # VEL-01: percentile parameter name and ownerMinutes preservation
    $p50 = Get-Percentile -Values @(5, 30, 35, 40, 45) -Percentile 50
    Write-T487Check ($p50 -eq 35) 'VEL-01: Get-Percentile -Percentile 50 returns 35'
    $velocityText = Get-T487SourceText 'scripts/lib/ProjectVelocity.psm1'
    $worklogFn = Get-T487FunctionText -FilePath $velocityModulePath -FunctionName 'Read-ProjectWorklog'
    Write-T487Check (
        ($velocityText -notmatch 'Get-Percentile[^\r\n]*-P\s+0\.50') -and $worklogFn.Contains('ownerMinutes')
    ) 'VEL-01: ProjectVelocity.psm1 drops -P 0.50 and preserves ownerMinutes in Read-ProjectWorklog'

    # MCP-02: strict boolean parser
    foreach ($boolCase in @(
        @{ Expression = { & $mcpModule { ConvertTo-McpStrictBool -Value 'false' -Name 't487False' } }; Expected = $false; Label = "'false'" },
        @{ Expression = { & $mcpModule { ConvertTo-McpStrictBool -Value 'true' -Name 't487True' } }; Expected = $true; Label = "'true'" },
        @{ Expression = { & $mcpModule { ConvertTo-McpStrictBool -Value $false -Name 't487BoolFalse' } }; Expected = $false; Label = '$false' }
    )) {
        $parsedBool = $null
        $boolError = ''
        try { $parsedBool = & $boolCase.Expression } catch { $boolError = [string]$_.Exception.Message }
        Write-T487Check (($boolError -eq '') -and ($parsedBool -is [bool]) -and ($parsedBool -eq $boolCase.Expected)) ("MCP-02: ConvertTo-McpStrictBool parses $($boolCase.Label)")
    }
    $maybeErr = Get-T487ThrownMessage -Action {
        & $mcpModule { ConvertTo-McpStrictBool -Value 'maybe' -Name 't487Maybe' }
    }
    Write-T487Check ($maybeErr.Contains('MCP_INVALID_BOOL')) "MCP-02: ConvertTo-McpStrictBool throws MCP_INVALID_BOOL on 'maybe'"

    # MCP-02..04: df-mcp.ps1 JSON-RPC version rejection and capability-map.json fail-closed pin
    $badVersion = Invoke-T487McpStdio -RequestLine '{"jsonrpc":"1.0","id":7,"method":"initialize"}'
    $badVersionOk = $false
    $badVersionErr = ''
    try {
        $badVersionReply = $badVersion.StdOut.Trim() | ConvertFrom-Json
        $badVersionOk = ($badVersionReply.jsonrpc -ceq '2.0') -and
            ($null -ne $badVersionReply.PSObject.Properties['error']) -and
            ($badVersionReply.error.code -eq -32600)
    } catch {
        $badVersionErr = $_.Exception.Message
    }
    Write-T487Check $badVersionOk 'MCP-03: df-mcp.ps1 rejects jsonrpc=1.0 with -32600'

    $dfMcpSource = Get-T487SourceText 'scripts/df-mcp.ps1'
    $mcpModuleSource = Get-T487SourceText 'scripts/lib/DfMcp.psm1'
    $requestFn = Get-T487FunctionText -FilePath $mcpModulePath -FunctionName 'Invoke-McpRequest'
    Write-T487Check (
        $dfMcpSource.Contains('capability-map.json') -and
        $dfMcpSource.Contains('catalogSha256') -and
        $dfMcpSource.Contains('ExpectedCatalogSha256') -and
        ($requestFn -match '(?i)(Test-McpToolCatalogPin|Get-McpToolCatalogPin|MCP_[A-Z_]*PIN|catalogSha256|RUG_PULL|pinMismatch|sha256)') -and
        ($requestFn.Contains("'initialize'") -and $requestFn.Contains("'tools/list'") -and $requestFn.Contains("'tools/call'"))
    ) 'MCP-02: capability-map.json SHA-256 pin is loaded and enforced fail-closed on initialize/tools/list/tools/call'

    $pinCtx = @{
        ProjectRoot           = $V2Root
        IndexPath             = Join-Path $tempRoot 'mcp-pin-index.sqlite'
        AuditLogPath          = Join-Path $tempRoot 'mcp-pin-audit.jsonl'
        ExpectedCatalogSha256 = ('0' * 64)
        AllowedExternalRoots  = @($tempRoot)
    }
    foreach ($pinCase in @(
        @{ Request = '{"jsonrpc":"2.0","id":11,"method":"initialize"}'; Label = 'initialize' },
        @{ Request = '{"jsonrpc":"2.0","id":12,"method":"tools/list"}'; Label = 'tools/list' },
        @{ Request = '{"jsonrpc":"2.0","id":13,"method":"tools/call","params":{"name":"ping","arguments":{}}}'; Label = 'tools/call' }
    )) {
        $pinReplyOk = $false
        $pinReplyErr = ''
        try {
            $pinReply = Invoke-McpRequest -RequestJson $pinCase.Request -Context $pinCtx | ConvertFrom-Json
            $pinReplyOk = ($null -ne $pinReply.PSObject.Properties['error']) -or
                ($null -ne $pinReply.PSObject.Properties['result'] -and [bool]$pinReply.result.isError)
        } catch {
            $pinReplyErr = $_.Exception.Message
        }
        Write-T487Check $pinReplyOk ("MCP-02: Invoke-McpRequest fails closed on mismatched catalog pin for '$($pinCase.Label)'")
    }

    # MCP-03: gate_run canonical path containment
    $gateRunBody = Get-T487SwitchClauseBody -Text (Get-T487SourceText 'scripts/lib/DfMcpToolCall.ps1') -Label 'gate_run'
    $containedFn = Get-T487FunctionText -FilePath $mcpModulePath -FunctionName 'Assert-McpProjectContainedPath'
    Write-T487Check (
        ($gateRunBody -match '(?i)(Assert-McpProjectContainedPath|Assert-McpAllowedPath|GetFullPath|Canonical)') -and
        ($gateRunBody -match '(?i)(-ProjectRoot\s+\$projectRoot|StartsWith|MCP_PATH_OUTSIDE)') -and
        ($containedFn.Contains('Assert-KbLocalPath') -and $containedFn.Contains('StartsWith'))
    ) 'MCP-03: gate_run enforces canonical path containment'

    # MCP-P2-1: concurrent JSONL audit log retry
    $auditFn = Get-T487FunctionText -FilePath $mcpModulePath -FunctionName 'Write-McpAuditEntry'
    Write-T487Check (
        ($auditFn.Contains('AppendAllText')) -and
        ($auditFn -match '(?i)(for\s*\(|while\s*\(|1\.\.|retry|attempt)') -and
        ($auditFn -match '(?i)\bcatch\b')
    ) 'MCP-P2-1: Write-McpAuditEntry retries concurrent JSONL audit append'

    Write-T487Check ($mcpModuleSource.Contains('Write-McpAuditEntry')) 'MCP-P2-1: DfMcp.psm1 provides Write-McpAuditEntry'
} catch {
    $script:T487Fail++
    Write-Host "FAIL: T487_UNEXPECTED_ERROR - $($_.Exception.Message)"
} finally {
    if ($tempCreated -and [IO.Directory]::Exists($tempRoot)) {
        $tempBase = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd([IO.Path]::DirectorySeparatorChar, [IO.Path]::AltDirectorySeparatorChar)
        $canonicalTempPrefix = $tempBase + [IO.Path]::DirectorySeparatorChar
        if ($tempRoot.StartsWith($canonicalTempPrefix, [StringComparison]::OrdinalIgnoreCase) -and
            $tempRoot -cne $tempBase -and
            $tempRoot.StartsWith((Join-Path $canonicalTempPrefix 'df-t487-'), [StringComparison]::OrdinalIgnoreCase)) {
            [IO.Directory]::Delete($tempRoot, $true)
        }
    }
}

$total = $script:T487Pass + $script:T487Fail
Write-Host "SUMMARY: total=$total pass=$script:T487Pass fail=$script:T487Fail"
if ($script:T487Fail -gt 0) { exit 1 }
exit 0
