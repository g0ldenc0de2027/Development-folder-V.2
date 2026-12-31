#Requires -Version 7.6
[CmdletBinding()]
param(
    [string]$ProjectRoot,
    [string]$IndexPath,
    [string]$AuditLogPath,
    [string]$CallerProjectId,
    [string]$CallerRole = 'role:lead-ai',
    [string]$ExpectedCatalogSha256 = '',
    [string[]]$AllowedExternalRoots = @()
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if ([string]::IsNullOrWhiteSpace($ProjectRoot)) {
    $ProjectRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
}

$explicitPinConfigured = -not [string]::IsNullOrWhiteSpace($ExpectedCatalogSha256)
$capMapPath = Join-Path (Split-Path -Parent $PSScriptRoot) 'config/capability-map.json'
if (Test-Path -LiteralPath $capMapPath -PathType Leaf) {
    try {
        $capMap = [IO.File]::ReadAllText($capMapPath, [Text.UTF8Encoding]::new($false)) | ConvertFrom-Json -ErrorAction Stop
        if (-not $explicitPinConfigured) {
            if ($null -ne $capMap.layerA -and $null -ne $capMap.layerA.mcp -and -not [string]::IsNullOrWhiteSpace([string]$capMap.layerA.mcp.catalogSha256)) {
                $ExpectedCatalogSha256 = [string]$capMap.layerA.mcp.catalogSha256
            } else {
                throw 'catalogSha256 is missing in capability-map.json'
            }
        }
    } catch {
        throw ('MCP_CAPABILITY_MAP_INVALID: ' + $_.Exception.Message)
    }
} elseif (-not $explicitPinConfigured) {
    throw 'MCP_CAPABILITY_MAP_INVALID: capability-map.json is missing'
}

Import-Module (Join-Path $PSScriptRoot 'lib/DfMcp.psm1') -Force

# Auto-bind CallerProjectId from .etalon.json (projectId/project_id) or knowledge/catalog.json only when omitted.
if (-not $PSBoundParameters.ContainsKey('CallerProjectId')) {
    $etalonCandidates = @(
        (Join-Path $ProjectRoot '.etalon.json')
    )
    $parent1 = Split-Path -Parent $ProjectRoot
    if (-not [string]::IsNullOrWhiteSpace($parent1) -and (Split-Path -Leaf $parent1) -ceq '.worktrees') {
        $adminRoot = Split-Path -Parent $parent1
        if (-not [string]::IsNullOrWhiteSpace($adminRoot)) {
            $etalonCandidates += (Join-Path $adminRoot '.etalon.json')
        }
    }
    foreach ($ep in $etalonCandidates) {
        if (-not [IO.File]::Exists($ep)) { continue }
        try {
            $ed = [IO.File]::ReadAllText($ep, [Text.UTF8Encoding]::new($false)) | ConvertFrom-Json
            foreach ($propName in @('projectId', 'project_id')) {
                if ($ed.PSObject.Properties[$propName] -and -not [string]::IsNullOrWhiteSpace([string]$ed.$propName)) {
                    $CallerProjectId = ([string]$ed.$propName).Trim()
                    break
                }
            }
            if (-not [string]::IsNullOrWhiteSpace($CallerProjectId)) { break }
        } catch {}
    }
    if ([string]::IsNullOrWhiteSpace($CallerProjectId)) {
        $catPath = Join-Path $ProjectRoot 'knowledge/catalog.json'
        if ([IO.File]::Exists($catPath)) {
            try {
                $catDoc = [IO.File]::ReadAllText($catPath, [Text.UTF8Encoding]::new($false)) | ConvertFrom-Json
                if ($catDoc.PSObject.Properties['projectId'] -and -not [string]::IsNullOrWhiteSpace([string]$catDoc.projectId)) {
                    $CallerProjectId = ([string]$catDoc.projectId).Trim()
                }
            } catch {}
        }
    }
}

$utf8NoBom = [Text.UTF8Encoding]::new($false)
[Console]::InputEncoding = $utf8NoBom
[Console]::OutputEncoding = $utf8NoBom

$context = @{
    ProjectRoot            = $ProjectRoot
    IndexPath              = $IndexPath
    AuditLogPath           = $AuditLogPath
    DefaultCallerProjectId = $CallerProjectId
    DefaultCallerRole      = $CallerRole
    ExpectedCatalogSha256  = $ExpectedCatalogSha256
    AllowedExternalRoots   = $AllowedExternalRoots
}

$stdin = [IO.StreamReader]::new([Console]::OpenStandardInput(), $utf8NoBom)
$stdout = [IO.StreamWriter]::new([Console]::OpenStandardOutput(), $utf8NoBom)
$stdout.NewLine = "`n"
try {
    while ($null -ne ($line = $stdin.ReadLine())) {
        if ([string]::IsNullOrWhiteSpace($line)) { continue }
        try {
            $reply = Invoke-McpRequest -RequestJson $line -Context $context
            if ($null -ne $reply) {
                $stdout.WriteLine($reply)
                $stdout.Flush()
            }
        } catch {
            $replyId = $null
            $doc = $null
            try {
                $doc = [Text.Json.JsonDocument]::Parse($line)
                if ($doc.RootElement.ValueKind -eq [Text.Json.JsonValueKind]::Object) {
                    $idProp = [Text.Json.JsonElement]::new()
                    if ($doc.RootElement.TryGetProperty('id', [ref]$idProp)) {
                        switch ($idProp.ValueKind) {
                            ([Text.Json.JsonValueKind]::String) { $replyId = $idProp.GetString() }
                            ([Text.Json.JsonValueKind]::Number) {
                                $lVal = 0L
                                if ($idProp.TryGetInt64([ref]$lVal)) { $replyId = $lVal } else { $replyId = $idProp.GetDouble() }
                            }
                            default { $replyId = $null }
                        }
                    }
                }
            } catch {
                $replyId = $null
            } finally {
                if ($null -ne $doc) { $doc.Dispose() }
            }
            $errReply = ([ordered]@{
                jsonrpc = '2.0'
                id      = $replyId
                error   = [ordered]@{ code = -32603; message = 'Internal error' }
            } | ConvertTo-Json -Depth 4 -Compress)
            $stdout.WriteLine($errReply)
            $stdout.Flush()
        }
    }
} finally {
    $stdout.Dispose()
    $stdin.Dispose()
}
exit 0
